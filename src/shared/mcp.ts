export type McpServerConfig = {
  id: string;
  name: string;
  revision: string;
  transport: 'stdio';
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
} | {
  id: string;
  name: string;
  revision: string;
  transport: 'http';
  url: string;
};

export interface McpServerView {
  config: McpServerConfig;
  connected: boolean;
  hasToken: boolean;
}

export interface McpToolSummary {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  fingerprint: string;
}

export interface McpContextItem {
  key: string;
  kind: 'resource' | 'template' | 'prompt';
  name: string;
  description: string;
  uri?: string;
  fields: { name: string; description?: string; required?: boolean }[];
}
