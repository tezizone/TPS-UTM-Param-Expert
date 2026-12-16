import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../../config/env.ts';
import type { TrafficMode } from '../../analytics/ingestionService.ts';
import {
  assertWorkspaceAccess,
  extractClientIp,
  requireAuth,
  type AuthenticatedSession,
} from '../../auth/policies.ts';
import { recordAuditLog } from '../../db/auditAndDemo.ts';
import {
  AI_PROVIDER_PRESETS,
  encryptAiApiKey,
  getAiConversationMessages,
  listAiConversations,
  listAiProviders,
  maskApiKey,
  runAssistantDiagnosisChat,
  serializeAiProvider,
  testAiProviderConnection,
  VALID_AI_PRESETS,
  validateAiEndpointUrl,
  type AiGatewayAdapters,
  type AiProviderPresetId,
  type AiProviderRecord,
} from '../../ai/aiService.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

function validateOptionalProject(
  db: DatabaseSync,
  workspaceId: number,
  rawProjectId: unknown,
  res: express.Response
): { valid: true; projectId: number | null } | { valid: false } {
  if (rawProjectId === undefined || rawProjectId === null || String(rawProjectId).trim() === '') {
    return { valid: true, projectId: null };
  }
  const pid = Number(rawProjectId);
  if (!Number.isInteger(pid) || pid <= 0) {
    sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project_id.');
    return { valid: false };
  }
  const project = db
    .prepare('SELECT id, workspace_id FROM projects WHERE id = ?')
    .get(pid) as unknown as { id: number; workspace_id: number } | undefined;

  if (!project) {
    sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
    return { valid: false };
  }
  if (project.workspace_id !== workspaceId) {
    sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Project does not belong to the active workspace.');
    return { valid: false };
  }
  return { valid: true, projectId: project.id };
}

export function createAiRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  adapters?: AiGatewayAdapters
): express.Router {
  const router = express.Router();
  router.use(requireAuth(db, config));

  const authorizeScope = (
    req: express.Request,
    res: express.Response,
    requireProviderAdmin: boolean
  ): { workspaceId: number; auth: AuthenticatedSession } | null => {
    const auth = res.locals.auth as AuthenticatedSession;
    const rawWs = req.query.workspace_id ?? (req.body as Record<string, unknown>)?.workspace_id;
    const workspaceId = rawWs ? Number(rawWs) : auth.activeWorkspaceId;

    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace_id.');
      return null;
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
      return null;
    }

    if (requireProviderAdmin) {
      if (auth.isDemoAccount) {
        sendApiError(
          res,
          403,
          'DEMO_SANDBOX_RESTRICTED',
          'Demo sandbox accounts cannot configure or test external AI providers. Use the built-in offline diagnostic mode instead.'
        );
        return null;
      }
      if (access.role !== 'owner_admin') {
        sendApiError(
          res,
          403,
          'FORBIDDEN',
          'Only workspace owners/admins can manage AI provider gateway credentials.'
        );
        return null;
      }
    }

    return { workspaceId, auth };
  };

  // GET /api/v1/ai/providers — list masked AI providers & presets
  router.get('/providers', (req, res) => {
    const scope = authorizeScope(req, res, false);
    if (!scope) return;

    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, {
      workspace_id: scope.workspaceId,
      providers: listAiProviders(db, scope.workspaceId),
      presets: AI_PROVIDER_PRESETS,
    });
  });

  // POST /api/v1/ai/providers — create encrypted OpenAI-compatible provider with SSRF validation
  router.post('/providers', async (req, res) => {
    const scope = authorizeScope(req, res, true);
    if (!scope) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
    const presetRaw = String(body.provider_preset || 'openai').trim() as AiProviderPresetId;
    const baseUrlRaw = typeof body.base_url === 'string' ? body.base_url.trim() : '';
    const modelId = typeof body.model_id === 'string' ? body.model_id.trim().slice(0, 120) : '';
    const apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
    const allowPrivate = body.allow_private_endpoint === true;
    const timeoutMs = Number(body.timeout_ms ?? 15000);
    const maxTokens = Number(body.max_tokens ?? 900);
    const enabled = body.enabled !== false;
    let isDefault = body.is_default === true;

    if (name.length < 2) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Provider configuration name must be at least 2 characters.');
    }
    if (!VALID_AI_PRESETS.has(presetRaw)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Unsupported AI provider preset.');
    }
    if (!modelId) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Model ID is required.');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 3000 || timeoutMs > 45000) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'timeout_ms must be between 3000 and 45000.');
    }
    if (!Number.isInteger(maxTokens) || maxTokens < 100 || maxTokens > 4096) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'max_tokens must be between 100 and 4096.');
    }

    const endpointCheck = await validateAiEndpointUrl(baseUrlRaw, allowPrivate, adapters?.lookupIps);
    if (!endpointCheck.allowed) {
      return sendApiError(
        res,
        422,
        endpointCheck.blockCode || 'SSRF_BLOCKED',
        endpointCheck.reason || 'Provider endpoint rejected by SSRF guard.',
        { hostname: endpointCheck.hostname, resolved_ips: endpointCheck.resolvedIps }
      );
    }

    const existingCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM ai_provider_configs WHERE workspace_id = ?')
      .get(scope.workspaceId) as unknown as { cnt: number };
    if (Number(existingCount?.cnt ?? 0) === 0) {
      isDefault = true;
    }

    const apiKeyEnc = apiKey ? encryptAiApiKey(apiKey) : null;
    const apiKeyPrefix = apiKey ? maskApiKey(apiKey) : '';
    const now = new Date().toISOString();

    let createdId = 0;
    db.exec('BEGIN');
    try {
      if (isDefault) {
        db.prepare('UPDATE ai_provider_configs SET is_default = 0 WHERE workspace_id = ?').run(
          scope.workspaceId
        );
      }
      const ins = db
        .prepare(
          `INSERT INTO ai_provider_configs (
             workspace_id, name, provider_preset, base_url, model_id,
             api_key_enc, api_key_prefix, allow_private_endpoint,
             timeout_ms, max_tokens, is_default, enabled,
             created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          scope.workspaceId,
          name,
          presetRaw,
          endpointCheck.normalizedBaseUrl,
          modelId,
          apiKeyEnc,
          apiKeyPrefix,
          allowPrivate ? 1 : 0,
          timeoutMs,
          maxTokens,
          isDefault ? 1 : 0,
          enabled ? 1 : 0,
          scope.auth.userId,
          now,
          now
        );
      createdId = Number(ins.lastInsertRowid);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'ai.provider.created',
      targetType: 'ai_provider_config',
      targetId: createdId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        name,
        provider_preset: presetRaw,
        endpoint_host: endpointCheck.hostname,
        model_id: modelId,
        allow_private_endpoint: allowPrivate,
        has_api_key: Boolean(apiKeyEnc),
        is_default: isDefault,
      },
    });

    const created = db
      .prepare('SELECT * FROM ai_provider_configs WHERE id = ?')
      .get(createdId) as unknown as AiProviderRecord;

    return sendApiSuccess(res, { provider: serializeAiProvider(created) }, 201);
  });

  // PATCH /api/v1/ai/providers/:id — update AI provider settings or rotate API key
  router.patch('/providers/:id', async (req, res) => {
    const scope = authorizeScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid provider ID.');
    }

    const existing = db
      .prepare('SELECT * FROM ai_provider_configs WHERE id = ?')
      .get(id) as unknown as AiProviderRecord | undefined;

    if (!existing) {
      return sendApiError(res, 404, 'AI_PROVIDER_NOT_FOUND', 'AI provider configuration not found.');
    }
    if (existing.workspace_id !== scope.workspaceId) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'AI provider belongs to another workspace.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const name =
      typeof body.name === 'string' && body.name.trim().length >= 2
        ? body.name.trim().slice(0, 80)
        : existing.name;
    const presetRaw =
      typeof body.provider_preset === 'string' && VALID_AI_PRESETS.has(body.provider_preset as AiProviderPresetId)
        ? (body.provider_preset as AiProviderPresetId)
        : existing.provider_preset;
    const modelId =
      typeof body.model_id === 'string' && body.model_id.trim()
        ? body.model_id.trim().slice(0, 120)
        : existing.model_id;
    const allowPrivate =
      typeof body.allow_private_endpoint === 'boolean'
        ? body.allow_private_endpoint
        : Number(existing.allow_private_endpoint) === 1;
    const rawBaseUrl =
      typeof body.base_url === 'string' && body.base_url.trim()
        ? body.base_url.trim()
        : existing.base_url;

    const endpointCheck = await validateAiEndpointUrl(rawBaseUrl, allowPrivate, adapters?.lookupIps);
    if (!endpointCheck.allowed) {
      return sendApiError(
        res,
        422,
        endpointCheck.blockCode || 'SSRF_BLOCKED',
        endpointCheck.reason || 'Provider endpoint rejected by SSRF guard.'
      );
    }

    const timeoutMs = body.timeout_ms !== undefined ? Number(body.timeout_ms) : existing.timeout_ms;
    const maxTokens = body.max_tokens !== undefined ? Number(body.max_tokens) : existing.max_tokens;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 3000 || timeoutMs > 45000) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'timeout_ms must be between 3000 and 45000.');
    }
    if (!Number.isInteger(maxTokens) || maxTokens < 100 || maxTokens > 4096) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'max_tokens must be between 100 and 4096.');
    }

    let apiKeyEnc = existing.api_key_enc;
    let apiKeyPrefix = existing.api_key_prefix;
    if (typeof body.api_key === 'string' && body.api_key.trim().length > 0) {
      const trimmedKey = body.api_key.trim();
      apiKeyEnc = encryptAiApiKey(trimmedKey);
      apiKeyPrefix = maskApiKey(trimmedKey);
    } else if (body.clear_api_key === true) {
      apiKeyEnc = null;
      apiKeyPrefix = '';
    }

    const enabled =
      typeof body.enabled === 'boolean' ? (body.enabled ? 1 : 0) : existing.enabled;
    const isDefault =
      typeof body.is_default === 'boolean' ? (body.is_default ? 1 : 0) : existing.is_default;
    const now = new Date().toISOString();

    db.exec('BEGIN');
    try {
      if (isDefault === 1) {
        db.prepare('UPDATE ai_provider_configs SET is_default = 0 WHERE workspace_id = ?').run(
          scope.workspaceId
        );
      }
      db.prepare(
        `UPDATE ai_provider_configs
         SET name = ?, provider_preset = ?, base_url = ?, model_id = ?,
             api_key_enc = ?, api_key_prefix = ?, allow_private_endpoint = ?,
             timeout_ms = ?, max_tokens = ?, is_default = ?, enabled = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ?`
      ).run(
        name,
        presetRaw,
        endpointCheck.normalizedBaseUrl,
        modelId,
        apiKeyEnc,
        apiKeyPrefix,
        allowPrivate ? 1 : 0,
        timeoutMs,
        maxTokens,
        isDefault,
        enabled,
        now,
        id,
        scope.workspaceId
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'ai.provider.updated',
      targetType: 'ai_provider_config',
      targetId: id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        name,
        endpoint_host: endpointCheck.hostname,
        enabled: enabled === 1,
        is_default: isDefault === 1,
        allow_private_endpoint: allowPrivate,
      },
    });

    const updated = db
      .prepare('SELECT * FROM ai_provider_configs WHERE id = ?')
      .get(id) as unknown as AiProviderRecord;

    return sendApiSuccess(res, { provider: serializeAiProvider(updated) });
  });

  // DELETE /api/v1/ai/providers/:id — remove AI provider configuration
  router.delete('/providers/:id', (req, res) => {
    const scope = authorizeScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid provider ID.');
    }

    const existing = db
      .prepare('SELECT id, workspace_id, name FROM ai_provider_configs WHERE id = ?')
      .get(id) as unknown as { id: number; workspace_id: number; name: string } | undefined;

    if (!existing) {
      return sendApiError(res, 404, 'AI_PROVIDER_NOT_FOUND', 'AI provider configuration not found.');
    }
    if (existing.workspace_id !== scope.workspaceId) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'AI provider belongs to another workspace.');
    }

    db.prepare('DELETE FROM ai_provider_configs WHERE id = ? AND workspace_id = ?').run(
      id,
      scope.workspaceId
    );

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'ai.provider.deleted',
      targetType: 'ai_provider_config',
      targetId: id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { name: existing.name },
    });

    return sendApiSuccess(res, { deleted: true, id });
  });

  // POST /api/v1/ai/providers/:id/test — SSRF-checked OpenAI-compatible connectivity check
  router.post('/providers/:id/test', async (req, res) => {
    const scope = authorizeScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid provider ID.');
    }

    const provider = db
      .prepare('SELECT * FROM ai_provider_configs WHERE id = ?')
      .get(id) as unknown as AiProviderRecord | undefined;

    if (!provider) {
      return sendApiError(res, 404, 'AI_PROVIDER_NOT_FOUND', 'AI provider configuration not found.');
    }
    if (provider.workspace_id !== scope.workspaceId) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'AI provider belongs to another workspace.');
    }

    const result = await testAiProviderConnection({ provider, adapters });
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE ai_provider_configs
       SET last_test_status = ?, last_test_message = ?, last_tested_at = ?, updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(result.status, result.message, now, now, id, scope.workspaceId);

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'ai.provider.tested',
      targetType: 'ai_provider_config',
      targetId: id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { status: result.status, endpoint_host: result.endpointHost },
    });

    const updated = db
      .prepare('SELECT * FROM ai_provider_configs WHERE id = ?')
      .get(id) as unknown as AiProviderRecord;

    return sendApiSuccess(res, {
      ok: result.ok,
      status: result.status,
      message: result.message,
      endpoint_host: result.endpointHost,
      provider: serializeAiProvider(updated),
    });
  });

  // GET /api/v1/ai/conversations — list user's threads in active workspace
  router.get('/conversations', (req, res) => {
    const scope = authorizeScope(req, res, false);
    if (!scope) return;

    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, {
      workspace_id: scope.workspaceId,
      conversations: listAiConversations(db, scope.workspaceId, scope.auth.userId),
    });
  });

  // GET /api/v1/ai/conversations/:id/messages — fetch thread messages + shared context disclosures
  router.get('/conversations/:id/messages', (req, res) => {
    const scope = authorizeScope(req, res, false);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid conversation ID.');
    }

    const conv = db
      .prepare(
        `SELECT c.*, p.name AS project_name
         FROM ai_conversations c
         LEFT JOIN projects p ON p.id = c.project_id
         WHERE c.id = ?`
      )
      .get(id) as unknown as
      | {
          id: number;
          workspace_id: number;
          user_id: number;
          project_id: number | null;
          project_name: string | null;
          title: string;
          traffic_mode: TrafficMode;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!conv) {
      return sendApiError(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
    }
    if (conv.workspace_id !== scope.workspaceId || conv.user_id !== scope.auth.userId) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Access to this conversation is denied.');
    }

    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, {
      conversation: {
        id: Number(conv.id),
        workspace_id: Number(conv.workspace_id),
        project_id: conv.project_id === null ? null : Number(conv.project_id),
        project_name: conv.project_name ? String(conv.project_name) : null,
        title: String(conv.title),
        traffic_mode: conv.traffic_mode,
        created_at: String(conv.created_at),
        updated_at: String(conv.updated_at),
      },
      messages: getAiConversationMessages(db, id),
    });
  });

  // DELETE /api/v1/ai/conversations/:id — delete user's thread
  router.delete('/conversations/:id', (req, res) => {
    const scope = authorizeScope(req, res, false);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid conversation ID.');
    }

    const conv = db
      .prepare('SELECT id, workspace_id, user_id FROM ai_conversations WHERE id = ?')
      .get(id) as unknown as { id: number; workspace_id: number; user_id: number } | undefined;

    if (!conv) {
      return sendApiError(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
    }
    if (conv.workspace_id !== scope.workspaceId || conv.user_id !== scope.auth.userId) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Access to this conversation is denied.');
    }

    db.prepare('DELETE FROM ai_conversations WHERE id = ?').run(id);
    return sendApiSuccess(res, { deleted: true, id });
  });

  // POST /api/v1/ai/chat — read-only evidence diagnosis with prompt-injection boundary & offline fallback
  router.post('/chat', async (req, res) => {
    const scope = authorizeScope(req, res, false);
    if (!scope) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (prompt.length < 2 || prompt.length > 2000) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Prompt must be between 2 and 2000 characters.');
    }

    const projectCheck = validateOptionalProject(db, scope.workspaceId, body.project_id, res);
    if (!projectCheck.valid) return;

    const trafficModeRaw = String(body.traffic_mode || 'live').toLowerCase();
    const trafficMode: TrafficMode = trafficModeRaw === 'test' ? 'test' : 'live';

    const conversationId = body.conversation_id ? Number(body.conversation_id) : null;
    if (conversationId !== null) {
      if (!Number.isInteger(conversationId) || conversationId <= 0) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid conversation_id.');
      }
      const existingConv = db
        .prepare('SELECT id, workspace_id, user_id FROM ai_conversations WHERE id = ?')
        .get(conversationId) as unknown as
        | { id: number; workspace_id: number; user_id: number }
        | undefined;
      if (!existingConv) {
        return sendApiError(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
      }
      if (existingConv.workspace_id !== scope.workspaceId || existingConv.user_id !== scope.auth.userId) {
        return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Conversation access denied.');
      }
    }

    const providerId = body.provider_id ? Number(body.provider_id) : null;
    if (providerId !== null && (!Number.isInteger(providerId) || providerId <= 0)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid provider_id.');
    }

    const preferOffline = body.prefer_offline === true;

    const result = await runAssistantDiagnosisChat({
      db,
      config,
      workspaceId: scope.workspaceId,
      userId: scope.auth.userId,
      isDemoAccount: scope.auth.isDemoAccount,
      conversationId,
      projectId: projectCheck.projectId,
      trafficMode,
      providerId,
      preferOffline,
      prompt,
      adapters,
    });

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'ai.assistant.queried',
      targetType: 'ai_conversation',
      targetId: result.conversation.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        execution_mode: result.assistantMessage.execution_mode,
        traffic_mode: trafficMode,
        project_id: projectCheck.projectId,
        tools_executed: result.assistantMessage.tools_invoked.map((t) => t.name),
      },
    });

    return sendApiSuccess(res, {
      conversation: result.conversation,
      user_message: result.userMessage,
      assistant_message: result.assistantMessage,
    });
  });

  return router;
}
