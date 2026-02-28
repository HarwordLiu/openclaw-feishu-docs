# openclaw-feishu-docs

Feishu Docs plugin for OpenClaw. It provides document/wiki/folder/search tools for agents, including a generic OpenAPI passthrough.

## Features

- Generic Feishu OpenAPI tool: `feishu_doc_api`
- Document tools:
  - `create_feishu_document`
  - `get_feishu_document_info`
  - `get_feishu_document_blocks`
  - `batch_create_feishu_blocks`
  - `update_feishu_block_text`
  - `delete_feishu_document_blocks`
- Drive tools:
  - `get_feishu_folder_files`
  - `create_feishu_folder`
  - `search_feishu_documents`
- Wiki tools:
  - `get_feishu_wiki_node`
  - `create_feishu_wiki_node`
- Table helper:
  - `create_feishu_table`

## Default routing rules

`create_feishu_document` applies these rules:

1. If `folderToken` is provided, create under that Drive folder.
2. If `directoryPath` is provided, resolve wiki path and create under that wiki node.
   - Relative path (e.g. `短视频/小金的点子`) is prefixed with `defaultWikiBasePath`.
   - Absolute path (e.g. `/短视频/小金的点子`) is resolved from wiki root.
3. Otherwise create in default wiki location (`defaultWikiSpaceId` + `defaultWikiParentNodeToken`).
4. If default wiki location is not configured, fallback to docx root API.

## Install

```bash
openclaw plugins install @harwordliu/openclaw-feishu-docs
```

Or local path:

```bash
openclaw plugins install -l ./openclaw-feishu-docs
```

Then enable plugin and restart gateway:

```bash
openclaw plugins enable feishu-docs
openclaw gateway restart
```

## Config

Configure in `~/.openclaw/openclaw.json`:

```json
{
  "plugins": {
    "entries": {
      "feishu-docs": {
        "enabled": true,
        "config": {
          "enabled": true,
          "authType": "tenant",
          "appId": "cli_xxx",
          "appSecret": "xxx",
          "baseUrl": "https://open.feishu.cn",
          "timeoutMs": 30000,
          "defaultWikiSpaceId": "7610313704118160572",
          "defaultWikiParentNodeToken": "",
          "defaultWikiBasePath": "/"
        }
      }
    }
  }
}
```

### Auth options

- `authType: "tenant"` uses `appId` + `appSecret` to fetch tenant token.
- `authType: "user"` uses `userAccessToken`.

## Notes

- This plugin is tool-focused (not a Feishu chat channel plugin).
- Config changes require `openclaw gateway restart`.
