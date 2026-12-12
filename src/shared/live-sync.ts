import type { TokenUsage } from './contracts.js';

export interface LiveMessage extends TokenUsage {
  origin: string;
  role: 'user' | 'assistant';
  text: string;
  created: number;
  cost: number | null;
  model: string | null;
  duration: number | null;
}

export interface SharedConversation {
  id: string;
  title: string;
  updated: number;
  count: number;
}

export interface SyncPosition {
  origin: string;
  seq: number;
}

export interface SyncPage {
  acks: SyncPosition[];
  entries: {seq: number; message: LiveMessage}[];
  more: boolean;
}

export interface LiveStatus {
  state: 'local' | 'paused' | 'signin' | 'pending' | 'syncing' | 'synced' | 'offline' | 'error';
  enabled: boolean;
  thread?: string;
  lastSynced?: number | null;
  error?: string;
}
