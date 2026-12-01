import { ICredentialType, INodeProperties } from "n8n-workflow";

export class ZenaMcpApi implements ICredentialType {
  name = "zenaMcpApi";
  displayName = "Zena MCP API";
  documentationUrl = "https://zena.fictoralabs.ae/docs/integrations/mcp/";
  properties: INodeProperties[] = [
    { displayName: "MCP API Key", name: "apiKey", type: "string", typeOptions: { password: true }, default: "", required: true, description: "Create a read-only key in Zena Settings → AI agents after enabling Allow AI agents (MCP)" },
    { displayName: "MCP Server URL", name: "serverUrl", type: "string", default: "https://zena.fictoralabs.ae/mcp", required: true, description: "Use the default endpoint, or your self-hosted HTTPS MCP endpoint" },
  ];
}
