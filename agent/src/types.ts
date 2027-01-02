export interface AgentConfig {
  apiTimeoutMs: number;
  downloadServerUrl: string;
  jobLimit: number;
  libraryDisplayRoot: string;
  libraryRoot: string;
  pollIntervalMs: number;
  serverCredentials: ServerCredentials;
  transferTimeoutMs: number;
}

export interface ServerCredentials {
  username: string;
  password: string;
}

export interface MoverJob {
  id: string;
  leaseId: string;
  sourceUrl: string;
  sourceHeaders?: Record<string, string>;
  targetRelativePath: string;
  title: string;
  season: number;
  episode: number;
}

export interface ClaimedJobs {
  jobs: MoverJob[];
}
