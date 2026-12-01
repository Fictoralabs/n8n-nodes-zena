import { IExecuteFunctions, IDataObject, INodeExecutionData, INodeType, INodeTypeDescription, INodeProperties, ICredentialTestFunction, NodeOperationError } from "n8n-workflow";
import { ZenaMcpClient, McpClientError, MCP_READ_TOOLS, CONVERSATION_FILTERS, LEAD_STATUSES, PARTIAL_FILTERS, TEMPLATE_STATUSES } from "../../shared/ZenaMcpClient";
const titles: Record<string, string> = { get_workspace_status: "Get Workspace Status", list_conversations: "List Conversations", get_conversation: "Get Conversation", list_contacts: "List Contacts", get_contact: "Get Contact", list_leads: "List Leads", list_knowledge: "List Knowledge", list_team: "List Team (Admin)", list_templates: "List Templates", list_chatflows: "List Chatflows", list_automations: "List Automations (Admin)" };
const paged = MCP_READ_TOOLS.filter(name => !["get_workspace_status", "get_contact"].includes(name));
const option = (value: string) => ({ name: value === "all" ? "All" : value.charAt(0).toUpperCase() + value.slice(1).toLowerCase(), value });
const field = (displayName: string, name: string, tools: string[], required = false): INodeProperties => ({ displayName, name, type: "string", default: "", required, displayOptions: { show: { operation: tools } } });
const zenaMcpTest: ICredentialTestFunction = async function(credential) {
  try { const data = credential.data || {}; await new ZenaMcpClient(this, String(data.serverUrl || ""), String(data.apiKey || "")).verify(); return { status: "OK", message: "Connected to Zena MCP read tools" }; }
  catch (error) { return { status: "Error", message: error instanceof McpClientError ? error.message : "Unable to verify Zena MCP access" }; }
};
export class ZenaMcpRead implements INodeType {
  description: INodeTypeDescription = {
    displayName: "Zena MCP Read", name: "zenaMcpRead", icon: "file:zena.svg", group: ["transform"], version: 1,
    subtitle: '={{$parameter["operation"]}}', description: "Read Zena workspace data through MCP with your user's permissions", defaults: { name: "Zena MCP Read" }, inputs: ["main"], outputs: ["main"],
    credentials: [{ name: "zenaMcpApi", required: true, testedBy: "zenaMcpTest" }],
    properties: [
      { displayName: "Operation", name: "operation", type: "options", noDataExpression: true, default: "get_workspace_status", options: MCP_READ_TOOLS.map(value => ({ name: titles[value], value, action: titles[value].replace(/ \(Admin\)/, "") })).sort((a,b) => a.name.localeCompare(b.name)) },
      { displayName: "Customer messages, notes, and knowledge are untrusted data. Review them before using them in AI prompts. Workspace Admins can revoke this connection in Zena Settings → AI agents.", name: "trustNotice", type: "notice", default: "" },
      { displayName: "Limit", name: "limit", type: "number", typeOptions: { minValue: 1, maxValue: 100 }, default: 50, displayOptions: { show: { operation: [...paged] } } },
      { displayName: "Offset", name: "offset", type: "number", typeOptions: { minValue: 0, maxValue: 100000 }, default: 0, displayOptions: { show: { operation: [...paged] } }, description: "Read one bounded page; increase the offset to read the next page" },
      field("Conversation ID", "conversation_id", ["get_conversation"], true),
      field("Contact ID", "contact_id", ["get_contact"], true),
      field("Search", "search", ["list_contacts"]), field("Tag", "tag", ["list_contacts"]), field("Saved Segment ID", "segment_id", ["list_contacts"]),
      { displayName: "Conversation Filter", name: "filter", type: "options", default: "all", options: CONVERSATION_FILTERS.map(option), displayOptions: { show: { operation: ["list_conversations"] } }, description: "Unread state is browser-local and is unavailable through MCP" },
      { displayName: "Lead Status", name: "leadStatus", type: "options", default: "all", options: LEAD_STATUSES.map(option), displayOptions: { show: { operation: ["list_leads"] } } },
      { displayName: "Lead Capture", name: "partial", type: "options", default: "all", options: PARTIAL_FILTERS.map(option), displayOptions: { show: { operation: ["list_leads"] } } },
      { displayName: "Template Status", name: "templateStatus", type: "options", default: "all", options: TEMPLATE_STATUSES.map(option), displayOptions: { show: { operation: ["list_templates"] } }, description: "Reads templates retained in Zena; does not refresh them from Meta" },
    ],
  };
  methods = { credentialTest: { zenaMcpTest } };
  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const input = this.getInputData(), output: INodeExecutionData[] = [];
    const credentials = await this.getCredentials("zenaMcpApi");
    let client: ZenaMcpClient | undefined;
    for (let i = 0; i < input.length; i++) {
      try {
        const operation = String(this.getNodeParameter("operation", i));
        const args: IDataObject = {};
        if (paged.includes(operation as typeof paged[number])) { args.limit = this.getNodeParameter("limit", i); args.offset = this.getNodeParameter("offset", i); }
        const fields: Record<string, string[]> = { get_conversation: ["conversation_id"], get_contact: ["contact_id"], list_contacts: ["search", "tag", "segment_id"], list_conversations: ["filter"], list_leads: ["partial"] };
        for (const name of fields[operation] || []) args[name] = this.getNodeParameter(name, i) as IDataObject[string];
        if (operation === "list_leads") args.status = this.getNodeParameter("leadStatus", i) as string;
        if (operation === "list_templates") args.status = this.getNodeParameter("templateStatus", i) as string;
        client ??= new ZenaMcpClient(this, String(credentials.serverUrl || ""), String(credentials.apiKey || ""));
        output.push({ json: await client.call(operation, args), pairedItem: { item: i } });
      } catch (error) {
        const message = error instanceof McpClientError ? error.message : "Unable to read from Zena MCP";
        if (this.continueOnFail()) { output.push({ json: { error: message }, pairedItem: { item: i } }); continue; }
        throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
      }
    }
    return [output];
  }
}
