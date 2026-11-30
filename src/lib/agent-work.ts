import type { AgentId } from '@/types/nova';
import type { CloudJob } from '@/lib/cloud/types';

/**
 * The cloud queue is the only place where the agents work without the owner
 * creating a task. These are the real job kinds the worker dispatches.
 */
const JOB_AGENT: Record<string, { agent: AgentId; label: string }> = {
  'nova.orchestrate': { agent: 'nova', label: 'Choosing the next company action' },
  'atlas.discover': { agent: 'atlas', label: 'Scanning for real prospects' },
  'atlas.research': { agent: 'atlas', label: 'Researching a lead' },
  'sterling.score': { agent: 'sterling', label: 'Scoring a lead' },
  'echo.draft_email': { agent: 'echo', label: 'Writing outreach' },
  'echo.draft_follow_up': { agent: 'echo', label: 'Writing a follow-up' },
  'closer.draft_reply': { agent: 'nova', label: 'Drafting a reply' },
  'relay.send_email': { agent: 'relay', label: 'Sending approved mail' },
  'relay.send_delivery': { agent: 'relay', label: 'Delivering finished work' },
  'relay.create_payment_intent': { agent: 'relay', label: 'Preparing checkout' },
  'relay.record_payment': { agent: 'relay', label: 'Recording a payment' },
  'relay.plan_retention': { agent: 'relay', label: 'Planning retention' },
  'forge.produce': { agent: 'forge', label: 'Producing paid work' },
  'sentinel.verify_lead': { agent: 'sentinel', label: 'Verifying a lead is a real business' },
  'sentinel.qa': { agent: 'sentinel', label: 'Checking quality' },
  'audit.run': { agent: 'sentinel', label: 'Running the audit' },
  'system.health_sweep': { agent: 'relay', label: 'Recovering the queue' },
  'memory.remember': { agent: 'nova', label: 'Writing company memory' },
};

export function jobAgent(kind: string): AgentId | null {
  return JOB_AGENT[kind]?.agent ?? null;
}

export function jobLabel(kind: string): string {
  return JOB_AGENT[kind]?.label ?? kind.replace(/[._]/g, ' ');
}

export interface AgentCloudWork {
  running: boolean;
  queued: number;
  activity: string | null;
}

/** A read-only view of the queue for one agent. It never invents a job. */
export function agentCloudWork(jobs: CloudJob[], agentId: AgentId): AgentCloudWork {
  const mine = jobs.filter((job) => jobAgent(job.kind) === agentId);
  const running = mine.find((job) => job.status === 'running');
  const queued = mine.filter((job) => job.status === 'queued').length;

  return {
    running: Boolean(running),
    queued,
    activity: running ? jobLabel(running.kind) : queued > 0 ? `${queued} queued` : null,
  };
}
