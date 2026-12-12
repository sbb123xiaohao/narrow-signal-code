import type { ReasoningLevel } from './contracts.js';

export const openAiApi = 'https://api.openai.com/v1';
export const chatGptUsageUrl = 'https://chatgpt.com/settings/usage';

export interface ChatGptAccountView {
  id: string;
  label: string;
  signedIn: boolean;
  sharing: boolean;
  quotaPaused: boolean;
}

export interface ChatGptPlanView {
  accounts: ChatGptAccountView[];
  persistent: boolean;
  desktop: boolean;
  pending: boolean;
  loginIssue?: string;
  lastAccount?: string;
}

export interface ChatGptModel {
  slug: string;
  name: string;
  context?: number;
  supportedEfforts?: ReasoningLevel[];
}
