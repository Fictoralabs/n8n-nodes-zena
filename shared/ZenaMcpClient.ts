import { IDataObject } from "n8n-workflow";

export const MCP_PROTOCOL_VERSION = "2025-11-25";
export const MCP_READ_TOOLS = ["get_workspace_status", "list_conversations", "get_conversation", "list_contacts", "get_contact", "list_leads", "list_knowledge", "list_team", "list_templates", "list_chatflows", "list_automations"] as const;
export type McpReadTool = typeof MCP_READ_TOOLS[number];
export const CONVERSATION_FILTERS = ["all", "mine", "open", "resolved", "website", "broadcasts"];
export const LEAD_STATUSES = ["all", "new", "contacted", "qualified", "converted", "lost"];
export const PARTIAL_FILTERS = ["all", "partial", "complete"];
export const TEMPLATE_STATUSES = ["all", "DRAFT", "PENDING", "APPROVED", "REJECTED", "PAUSED", "IN_APPEAL", "DISABLED", "ARCHIVED"];
const PAGED_TOOLS = MCP_READ_TOOLS.filter(tool => !["get_workspace_status", "get_contact"].includes(tool));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export class McpClientError extends Error {}
export function readArguments(tool: string, values: IDataObject): IDataObject {
  if (!(MCP_READ_TOOLS as readonly string[]).includes(tool)) throw new McpClientError("Choose a supported read operation");
  const paged = PAGED_TOOLS.includes(tool as McpReadTool);
  const allowed = paged ? ["limit", "offset"] : [];
  const extras: Record<string, string[]> = { list_conversations: ["filter"], get_conversation: ["conversation_id"], list_contacts: ["search", "tag", "segment_id"], get_contact: ["contact_id"], list_leads: ["status", "partial"], list_templates: ["status"] };
  allowed.push(...(extras[tool] || []));
  if (Object.keys(values).some(key => !allowed.includes(key))) throw new McpClientError("Unsupported MCP argument");
  const args: IDataObject = {};
  if (paged) {
    for (const [key, fallback, min, max] of [["limit", 50, 1, 100], ["offset", 0, 0, 100000]] as const) {
      const value = values[key] ?? fallback;
      if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new McpClientError(`Invalid ${key}: use an integer from ${min} to ${max}`);
      args[key] = value;
    }
  }
  for (const key of extras[tool] || []) {
    const value = values[key];
    if (key.endsWith("_id")) {
      if (key === "segment_id" && (value === undefined || value === "")) continue;
      if (typeof value !== "string" || !UUID.test(value)) throw new McpClientError(`Enter a valid ${key}`);
      args[key] = value;
    } else if (["search", "tag"].includes(key)) {
      if (value === undefined || value === "") continue;
      if (typeof value !== "string" || value.trim().length > 255) throw new McpClientError(`Invalid ${key}: use up to 255 characters`);
      args[key] = value.trim();
    } else {
      const options = key === "filter" ? CONVERSATION_FILTERS : key === "partial" ? PARTIAL_FILTERS : tool === "list_leads" ? LEAD_STATUSES : TEMPLATE_STATUSES;
      if (value !== undefined && (typeof value !== "string" || !options.includes(value))) throw new McpClientError(`Invalid ${key}`);
      args[key] = value ?? "all";
    }
  }
  return args;
}
type Context = { helpers: { request(options: IDataObject): Promise<unknown> } };
type RpcMessage = { jsonrpc?: string; id?: number; result?: unknown; error?: { code?: number; message?: string } };
function messageFor(body: unknown, id: number): RpcMessage {
  let messages: unknown[];
  if (typeof body === "string") {
    if (Buffer.byteLength(body) > 2 * 1024 * 1024) throw new McpClientError("MCP response exceeds the 2 MB limit");
    try { messages = [JSON.parse(body)]; }
    catch {
      messages = body.split(/\r?\n\r?\n/).flatMap(event => {
        const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
        if (!data) return [];
        try { return [JSON.parse(data)]; } catch { throw new McpClientError("Invalid MCP response"); }
      });
    }
  } else messages = [body];
  const message = messages.find(value => value && typeof value === "object" && (value as RpcMessage).id === id) as RpcMessage | undefined;
  if (!message || message.jsonrpc !== "2.0") throw new McpClientError("MCP response did not match the request");
  if (message.error) throw new McpClientError(`MCP request failed (${message.error.code ?? "unknown"})`);
  if (!("result" in message)) throw new McpClientError("MCP result is missing");
  return message;
}
export class ZenaMcpClient {
  private nextId = 1;
  private initialized = false;
  private sessionId?: string;
  private url: string;
  constructor(private context: Context, serverUrl: string, private apiKey: string) {
    let url: URL;
    try { url = new URL(serverUrl); } catch { throw new McpClientError("Enter a valid MCP server URL"); }
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || url.hash || url.search) throw new McpClientError("Use an HTTPS MCP URL without credentials, query, or fragment; HTTP is allowed only on loopback");
    if (!apiKey.startsWith("zena_live_") || /[\r\n]/.test(apiKey)) throw new McpClientError("Enter a Zena MCP API key");
    this.url = url.href;
  }
  private async request(method: string, params?: IDataObject, notification = false): Promise<unknown> {
    const id = this.nextId++;
    const headers: IDataObject = { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    if (this.initialized) headers["MCP-Protocol-Version"] = MCP_PROTOCOL_VERSION;
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    let response: unknown;
    try { response = await this.context.helpers.request({ method: "POST", url: this.url, headers, body: { jsonrpc: "2.0", ...(notification ? {} : { id }), method, ...(params ? { params } : {}) }, json: true, timeout: 15000, followRedirect: false, followAllRedirects: false, resolveWithFullResponse: true }); }
    catch { throw new McpClientError("Unable to connect to Zena MCP. Check the endpoint, API key, workspace access, and plan."); }
    const full = response as { body?: unknown; headers?: Record<string, unknown>; statusCode?: number } | undefined;
    const body = full && typeof full === "object" && "body" in full ? full.body : response;
    if (full?.statusCode && (full.statusCode < 200 || full.statusCode >= 300)) throw new McpClientError(`Zena MCP returned HTTP ${full.statusCode}`);
    const sessionId = full?.headers?.["mcp-session-id"];
    if (typeof sessionId === "string") { if (sessionId.length > 1024 || /[\r\n]/.test(sessionId)) throw new McpClientError("Invalid MCP session"); this.sessionId = sessionId; }
    return notification ? undefined : messageFor(body, id).result;
  }
  async initialize(): Promise<void> {
    if (this.initialized) return;
    const result = await this.request("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "n8n-nodes-zena", version: "0.9.0" } }) as { protocolVersion?: string; capabilities?: { tools?: unknown } };
    if (result?.protocolVersion !== MCP_PROTOCOL_VERSION || !result.capabilities?.tools) throw new McpClientError("This server does not support the Zena MCP read protocol");
    this.initialized = true;
    await this.request("notifications/initialized", undefined, true);
  }
  async verify(): Promise<void> {
    await this.initialize();
    const result = await this.request("tools/list") as { tools?: { name: string }[] };
    if (!Array.isArray(result?.tools) || !MCP_READ_TOOLS.every(name => result.tools!.some(tool => tool.name === name))) throw new McpClientError("The endpoint is missing Zena MCP read tools");
  }
  async call(tool: string, values: IDataObject): Promise<IDataObject> {
    const args = readArguments(tool, values);
    await this.initialize();
    const result = await this.request("tools/call", { name: tool, arguments: args }) as { isError?: boolean; structuredContent?: IDataObject; content?: { type: string; text?: string }[] };
    if (!result || typeof result !== "object") throw new McpClientError("Invalid MCP tool result");
    if (result.isError) throw new McpClientError(String(result.structuredContent?.error || "Zena denied the MCP read operation"));
    if (result.structuredContent && typeof result.structuredContent === "object") return result.structuredContent;
    const text = result.content?.find(block => block.type === "text")?.text;
    try { const data = JSON.parse(text || ""); if (data && typeof data === "object" && !Array.isArray(data)) return data; } catch { /* Invalid results are rejected below. */ }
    throw new McpClientError("Zena returned an unsupported MCP tool result");
  }
}
