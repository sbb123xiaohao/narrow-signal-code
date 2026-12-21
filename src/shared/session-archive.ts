export const sessionArchiveLimit = 32 * 1024 * 1024;
export const sessionItemLimit = 5000;

export interface SessionRemoval {
  id: string;
  title: string;
  main: number;
  messages: number;
  tasks: number;
  applied: number;
  schedules: number;
  linked: boolean;
  revision: string;
}
