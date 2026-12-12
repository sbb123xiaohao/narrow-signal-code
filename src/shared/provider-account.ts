export type AccountProvider = 'openai' | 'anthropic' | 'openrouter-key' | 'openrouter-account';

export interface ProviderAccountReport {
  provider: AccountProvider;
  checked: number;
  range?: { from: string; to: string };
  days?: { date: string; amount: number; currency: string }[];
  totals?: { amount: number; currency: string }[];
  balance?: { limit: number | null; used: number; remaining: number | null; currency: 'USD' };
  localEstimate?: { cost: number; priced: number; turns: number };
}
