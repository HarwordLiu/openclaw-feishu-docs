const DEFAULT_BASE_URL = "https://open.feishu.cn";
const DEFAULT_TIMEOUT_MS = 30000;

function normalizeConfig(raw) {
  const cfg = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: cfg.enabled !== false,
    appId: typeof cfg.appId === "string" ? cfg.appId.trim() : "",
    appSecret: typeof cfg.appSecret === "string" ? cfg.appSecret.trim() : "",
    authType: cfg.authType === "user" ? "user" : "tenant",
    userAccessToken: typeof cfg.userAccessToken === "string" ? cfg.userAccessToken.trim() : "",
    baseUrl: typeof cfg.baseUrl === "string" && cfg.baseUrl.trim() ? cfg.baseUrl.trim() : DEFAULT_BASE_URL,
    timeoutMs:
      Number.isInteger(cfg.timeoutMs) && cfg.timeoutMs >= 1000 && cfg.timeoutMs <= 120000
        ? cfg.timeoutMs
        : DEFAULT_TIMEOUT_MS,
    defaultWikiSpaceId:
      typeof cfg.defaultWikiSpaceId === "string" ? cfg.defaultWikiSpaceId.trim() : "",
    defaultWikiParentNodeToken:
      typeof cfg.defaultWikiParentNodeToken === "string" ? cfg.defaultWikiParentNodeToken.trim() : "",
    defaultWikiBasePath:
      typeof cfg.defaultWikiBasePath === "string" && cfg.defaultWikiBasePath.trim()
        ? cfg.defaultWikiBasePath.trim()
        : "/",
  };
}

function textResult(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}

function normalizeDocId(input) {
  if (typeof input !== "string") {
    return "";
  }
  const raw = input.trim();
  if (!raw) {
    return "";
  }
  const slash = raw.lastIndexOf("/");
  if (slash >= 0 && slash < raw.length - 1) {
    return raw.slice(slash + 1).split("?")[0];
  }
  return raw.split("?")[0];
}

class FeishuClient {
  constructor(config) {
    this.config = config;
    this._tenantAccessToken = null;
    this._tenantTokenExpireAt = 0;
  }

  async getAccessToken() {
    if (this.config.authType === "user") {
      if (!this.config.userAccessToken) {
        throw new Error("authType=user but userAccessToken is empty");
      }
      return this.config.userAccessToken;
    }

    if (!this.config.appId || !this.config.appSecret) {
      throw new Error("appId/appSecret required for tenant auth");
    }

    if (this._tenantAccessToken && Date.now() < this._tenantTokenExpireAt) {
      return this._tenantAccessToken;
    }

    const body = {
      app_id: this.config.appId,
      app_secret: this.config.appSecret,
    };

    const tokenRes = await this.rawRequest({
      method: "POST",
      path: "/open-apis/auth/v3/tenant_access_token/internal",
      body,
      auth: false,
    });

    if (tokenRes.code !== 0 || !tokenRes.tenant_access_token) {
      throw new Error(`get tenant access token failed: ${tokenRes.msg || "unknown error"}`);
    }

    const ttlSec = Number(tokenRes.expire || 7200);
    this._tenantAccessToken = tokenRes.tenant_access_token;
    this._tenantTokenExpireAt = Date.now() + Math.max(300, ttlSec - 120) * 1000;
    return this._tenantAccessToken;
  }

  async rawRequest({ method, path, query, body, auth = true }) {
    const base = this.config.baseUrl.replace(/\/$/, "");
    const url = new URL(path.startsWith("/") ? `${base}${path}` : `${base}/${path}`);

    if (query && typeof query === "object") {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null || v === "") {
          continue;
        }
        url.searchParams.set(k, String(v));
      }
    }

    const headers = { "Content-Type": "application/json; charset=utf-8" };
    if (auth) {
      headers.Authorization = `Bearer ${await this.getAccessToken()}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const res = await fetch(url.toString(), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });

      const contentType = res.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        const text = await res.text();
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
        }
        return { ok: true, status: res.status, text };
      }

      const json = await res.json();
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${JSON.stringify(json).slice(0, 400)}`);
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async request(method, path, { query, body } = {}) {
    const data = await this.rawRequest({ method, path, query, body, auth: true });
    if (data && typeof data === "object" && "code" in data && data.code !== 0) {
      const msg = data.msg || data.message || "feishu api error";
      throw new Error(`${msg} (code=${data.code})`);
    }
    return data;
  }
}

function requiredString(value, name) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} is required`);
  }
  return value.trim();
}

function normalizeWikiPath(input) {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) {
    return "";
  }
  const compact = raw.replace(/\\+/g, "/").replace(/\/+/g, "/");
  const parts = compact.split("/").filter(Boolean);
  return `${raw.startsWith("/") ? "/" : ""}${parts.join("/")}`;
}

function joinWikiPath(basePath, relPath) {
  const base = normalizeWikiPath(basePath || "/") || "/";
  const rel = normalizeWikiPath(relPath);
  if (!rel) {
    return base;
  }
  if (rel.startsWith("/")) {
    return rel;
  }
  const baseTrim = base.endsWith("/") ? base.slice(0, -1) : base;
  return `${baseTrim}/${rel}`.replace(/\/+/g, "/");
}

export default function register(api) {
  const config = normalizeConfig(api.pluginConfig);
  const client = new FeishuClient(config);

  const listWikiChildren = async (spaceId, parentNodeToken) => {
    const items = [];
    let pageToken = "";

    for (;;) {
      const data = await client.request("GET", `/open-apis/wiki/v2/spaces/${spaceId}/nodes`, {
        query: {
          parent_node_token: parentNodeToken || undefined,
          page_size: 50,
          page_token: pageToken || undefined,
        },
      });
      const pageItems = Array.isArray(data?.data?.items) ? data.data.items : [];
      items.push(...pageItems);
      const hasMore = Boolean(data?.data?.has_more);
      pageToken = data?.data?.page_token || "";
      if (!hasMore || !pageToken) {
        break;
      }
    }

    return items;
  };

  const resolveWikiParentTokenByPath = async (spaceId, directoryPath) => {
    const fullPath = joinWikiPath(config.defaultWikiBasePath, directoryPath);
    const segments = fullPath.split("/").filter(Boolean);
    let parent = "";

    for (const seg of segments) {
      const children = await listWikiChildren(spaceId, parent);
      const match = children.find((item) => item && item.title === seg);
      if (!match || typeof match.node_token !== "string" || !match.node_token) {
        throw new Error(`wiki path not found: ${fullPath} (missing segment: ${seg})`);
      }
      parent = match.node_token;
    }

    return {
      fullPath,
      parentNodeToken: parent,
    };
  };

  const exec = async (runner) => {
    if (!config.enabled) {
      return textResult({ ok: false, error: "feishu-docs plugin disabled" });
    }
    try {
      const out = await runner();
      return textResult({ ok: true, ...out });
    } catch (error) {
      return textResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  };

  api.registerTool(
    {
      name: "feishu_doc_api",
      description: "Generic Feishu OpenAPI passthrough for all document capabilities.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["method", "path"],
        properties: {
          method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
          path: { type: "string", description: "API path, e.g. /open-apis/docx/v1/documents" },
          query: { type: "object", additionalProperties: true },
          body: { type: "object", additionalProperties: true },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const method = requiredString(params.method, "method").toUpperCase();
          const path = requiredString(params.path, "path");
          const data = await client.request(method, path, {
            query: params.query,
            body: params.body,
          });
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "create_feishu_document",
      description: "Create a new Feishu docx document.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["title"],
        properties: {
          title: { type: "string" },
          folderToken: { type: "string" },
          directoryPath: { type: "string", description: "Wiki path. Relative path will be prefixed by defaultWikiBasePath." },
          spaceId: { type: "string" },
          parentNodeToken: { type: "string" },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const title = requiredString(params.title, "title");

          if (!params.folderToken) {
            const spaceId =
              typeof params.spaceId === "string" && params.spaceId.trim()
                ? params.spaceId.trim()
                : config.defaultWikiSpaceId;

            let parentNodeToken =
              typeof params.parentNodeToken === "string" && params.parentNodeToken.trim()
                ? params.parentNodeToken.trim()
                : config.defaultWikiParentNodeToken;

            let resolvedPath = "";
            if (typeof params.directoryPath === "string" && params.directoryPath.trim()) {
              if (!spaceId) {
                throw new Error("spaceId is required when directoryPath is provided");
              }
              const resolved = await resolveWikiParentTokenByPath(spaceId, params.directoryPath);
              parentNodeToken = resolved.parentNodeToken;
              resolvedPath = resolved.fullPath;
            }

            if (spaceId) {
              const body = {
                node_type: "origin",
                obj_type: "docx",
                title,
              };
              if (parentNodeToken) {
                body.parent_node_token = parentNodeToken;
              }
              const data = await client.request("POST", `/open-apis/wiki/v2/spaces/${spaceId}/nodes`, {
                body,
              });
              return {
                data,
                routing: {
                  mode: resolvedPath ? "wiki-path" : "wiki-default",
                  spaceId,
                  parentNodeToken: parentNodeToken || null,
                  directoryPath: resolvedPath || null,
                },
              };
            }
          }

          const payload = { title };
          if (params.folderToken) {
            payload.folder_token = String(params.folderToken);
          }
          const data = await client.request("POST", "/open-apis/docx/v1/documents", { body: payload });
          return {
            data,
            routing: {
              mode: params.folderToken ? "folder-token" : "docx-root",
            },
          };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "get_feishu_document_info",
      description: "Get document metadata by document id or URL tail token.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["documentId"],
        properties: {
          documentId: { type: "string" },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const documentId = normalizeDocId(requiredString(params.documentId, "documentId"));
          const data = await client.request("GET", `/open-apis/docx/v1/documents/${documentId}`);
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "get_feishu_document_blocks",
      description: "List blocks in a document.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["documentId"],
        properties: {
          documentId: { type: "string" },
          pageSize: { type: "integer", minimum: 1, maximum: 500 },
          pageToken: { type: "string" },
          documentRevisionId: { type: "integer" },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const documentId = normalizeDocId(requiredString(params.documentId, "documentId"));
          const data = await client.request("GET", `/open-apis/docx/v1/documents/${documentId}/blocks`, {
            query: {
              page_size: params.pageSize,
              page_token: params.pageToken,
              document_revision_id: params.documentRevisionId,
            },
          });
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "batch_create_feishu_blocks",
      description: "Create child blocks under a parent block.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["documentId", "parentBlockId", "children"],
        properties: {
          documentId: { type: "string" },
          parentBlockId: { type: "string" },
          index: { type: "integer", minimum: 0 },
          children: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              additionalProperties: true,
              required: ["block_type"],
              properties: {
                block_type: { type: "integer" },
                heading1: { type: "object", additionalProperties: true },
                heading2: { type: "object", additionalProperties: true },
                heading3: { type: "object", additionalProperties: true },
                heading4: { type: "object", additionalProperties: true },
                heading5: { type: "object", additionalProperties: true },
                heading6: { type: "object", additionalProperties: true },
                heading7: { type: "object", additionalProperties: true },
                heading8: { type: "object", additionalProperties: true },
                heading9: { type: "object", additionalProperties: true },
                text: { type: "object", additionalProperties: true },
                bullet: { type: "object", additionalProperties: true },
                ordered: { type: "object", additionalProperties: true },
                code: { type: "object", additionalProperties: true },
                quote: { type: "object", additionalProperties: true },
                callout: { type: "object", additionalProperties: true },
                table: { type: "object", additionalProperties: true },
              },
            },
          },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const documentId = normalizeDocId(requiredString(params.documentId, "documentId"));
          const parentBlockId = requiredString(params.parentBlockId, "parentBlockId");
          const body = {
            children: params.children,
          };
          if (Number.isInteger(params.index)) {
            body.index = params.index;
          }
          const data = await client.request(
            "POST",
            `/open-apis/docx/v1/documents/${documentId}/blocks/${parentBlockId}/children`,
            { body },
          );
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "update_feishu_block_text",
      description: "Update text-like block content.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["documentId", "blockId", "text"],
        properties: {
          documentId: { type: "string" },
          blockId: { type: "string" },
          text: { type: "string" },
          blockType: { type: "integer", description: "Defaults to 2(text)" },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const documentId = normalizeDocId(requiredString(params.documentId, "documentId"));
          const blockId = requiredString(params.blockId, "blockId");
          const text = requiredString(params.text, "text");
          const blockType = Number.isInteger(params.blockType) ? params.blockType : 2;

          const body = {
            replace_text: true,
            block: {
              block_type: blockType,
              text: {
                elements: [{ text_run: { content: text } }],
                style: {},
              },
            },
          };

          const data = await client.request(
            "PATCH",
            `/open-apis/docx/v1/documents/${documentId}/blocks/${blockId}`,
            { body },
          );
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "delete_feishu_document_blocks",
      description: "Delete blocks from a document.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["documentId", "blockIds"],
        properties: {
          documentId: { type: "string" },
          blockIds: {
            type: "array",
            minItems: 1,
            items: { type: "string" },
          },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const documentId = normalizeDocId(requiredString(params.documentId, "documentId"));
          const blockIds = Array.isArray(params.blockIds) ? params.blockIds.map(String) : [];
          if (!blockIds.length) {
            throw new Error("blockIds is required");
          }
          const data = await client.request(
            "DELETE",
            `/open-apis/docx/v1/documents/${documentId}/blocks/batch_delete`,
            { body: { start_index: 0, end_index: blockIds.length, children_id: blockIds } },
          );
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "get_feishu_folder_files",
      description: "List files in a Feishu drive folder.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["folderToken"],
        properties: {
          folderToken: { type: "string" },
          pageSize: { type: "integer", minimum: 1, maximum: 200 },
          pageToken: { type: "string" },
          orderBy: { type: "string" },
          direction: { type: "string", enum: ["ASC", "DESC"] },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const folderToken = requiredString(params.folderToken, "folderToken");
          const data = await client.request("GET", "/open-apis/drive/v1/files", {
            query: {
              folder_token: folderToken,
              page_size: params.pageSize,
              page_token: params.pageToken,
              order_by: params.orderBy,
              direction: params.direction,
            },
          });
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "create_feishu_folder",
      description: "Create a folder under a parent folder token.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["name", "parentFolderToken"],
        properties: {
          name: { type: "string" },
          parentFolderToken: { type: "string" },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const data = await client.request("POST", "/open-apis/drive/v1/files/create_folder", {
            body: {
              name: requiredString(params.name, "name"),
              folder_token: requiredString(params.parentFolderToken, "parentFolderToken"),
            },
          });
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "search_feishu_documents",
      description: "Search docs via drive search endpoint.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string" },
          count: { type: "integer", minimum: 1, maximum: 200 },
          pageToken: { type: "string" },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const body = {
            query: requiredString(params.query, "query"),
            count: Number.isInteger(params.count) ? params.count : 20,
          };
          if (params.pageToken) {
            body.page_token = String(params.pageToken);
          }
          const data = await client.request("POST", "/open-apis/drive/v1/files/search", { body });
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "create_feishu_table",
      description: "Create a table block under a parent block.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["documentId", "parentBlockId", "rows", "cols"],
        properties: {
          documentId: { type: "string" },
          parentBlockId: { type: "string" },
          rows: { type: "integer", minimum: 1, maximum: 100 },
          cols: { type: "integer", minimum: 1, maximum: 20 },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const documentId = normalizeDocId(requiredString(params.documentId, "documentId"));
          const parentBlockId = requiredString(params.parentBlockId, "parentBlockId");
          const rows = Number(params.rows);
          const cols = Number(params.cols);

          const data = await client.request(
            "POST",
            `/open-apis/docx/v1/documents/${documentId}/blocks/${parentBlockId}/children`,
            {
              body: {
                children: [
                  {
                    block_type: 31,
                    table: {
                      property: { row_size: rows, column_size: cols },
                    },
                  },
                ],
              },
            },
          );
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "get_feishu_wiki_node",
      description: "Get wiki node information by token.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["wikiToken"],
        properties: {
          wikiToken: { type: "string" },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const wikiToken = requiredString(params.wikiToken, "wikiToken");
          const data = await client.request("GET", `/open-apis/wiki/v2/spaces/get_node`, {
            query: { token: wikiToken },
          });
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.registerTool(
    {
      name: "create_feishu_wiki_node",
      description: "Create a wiki node (optionally from existing doc token).",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["spaceId", "parentNodeToken", "title"],
        properties: {
          spaceId: { type: "string" },
          parentNodeToken: { type: "string" },
          title: { type: "string" },
          objToken: { type: "string" },
          objType: { type: "string" },
        },
      },
      async execute(_id, params) {
        return exec(async () => {
          const body = {
            space_id: requiredString(params.spaceId, "spaceId"),
            parent_node_token: requiredString(params.parentNodeToken, "parentNodeToken"),
            node_type: "origin",
            obj_type: typeof params.objType === "string" ? params.objType : "docx",
            obj_token: typeof params.objToken === "string" ? params.objToken : undefined,
            title: requiredString(params.title, "title"),
          };
          const data = await client.request("POST", "/open-apis/wiki/v2/spaces/create_node", { body });
          return { data };
        });
      },
    },
    { optional: true },
  );

  api.logger.info("[feishu-docs] loaded with tools: generic + docx + drive + wiki");
}
