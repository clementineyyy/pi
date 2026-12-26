// The browser and server contract for public web research tasks.

export type TaskState = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type TaskMode = "chat" | "research";
export type TaskMessageDelivery = "steer" | "followUp";

export type TaskSource = {
	readonly title: string;
	readonly url: string;
	readonly snippet: string;
};

export type ExecutionStep = {
	readonly id: string;
	readonly summary: string;
	readonly state: "running" | "waiting_approval" | "waiting_clarification" | "waiting_pc" | "blocked" | "completed" | "failed";
	readonly updatedAt: string;
	readonly capabilityUse?: CapabilityUse;
};

export type CapabilityUse = {
	readonly packageName: string;
	readonly capabilityName: string;
	readonly operationName: string;
};

export type TaskFileReference = {
	readonly cloudPath?: string;
	readonly pcPath?: string;
};

export type CoordinatorCompletionNotice = {
	readonly workerName: string;
	readonly state: "succeeded" | "failed" | "cancelled";
	readonly taskId?: string;
};

export type ResearchTask = {
	readonly id: string;
	readonly conversationId: string;
	readonly workerId?: string;
	readonly workerName?: string;
	readonly parentTaskId?: string;
	readonly coordinatedTaskId?: string;
	readonly completionNotice?: CoordinatorCompletionNotice;
	readonly depth?: 0 | 1;
	readonly urgency?: "urgent" | "normal";
	readonly mode: TaskMode;
	readonly request: string;
	readonly conversationTitle?: string;
	readonly state: TaskState;
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly summary?: string;
	readonly sources: readonly TaskSource[];
	readonly failure?: string;
	readonly fileReferences?: readonly TaskFileReference[];
	readonly steps?: readonly ExecutionStep[];
};

export type RuntimeConfiguration = {
	readonly modelEndpoint: string;
	readonly modelId: string;
	readonly modelCredentialConfigured: boolean;
	readonly searchEndpoint: string;
	readonly searchCredentialConfigured: boolean;
	readonly permissionMode: ExecutionPermissionMode;
	readonly permissionClassifierModelId: string;
	readonly permissionClassifierModelEndpoint: string;
	readonly permissionClassifierCredentialConfigured: boolean;
};

export type ExecutionPermissionMode = "auto" | "approval";

export type CreateTaskRequest = {
	readonly requestId: string;
	readonly request: string;
	readonly mode?: TaskMode;
	readonly conversationId?: string;
	readonly delivery?: TaskMessageDelivery;
	readonly fileReferences?: readonly TaskFileReference[];
};

export type ProactiveTaskState = "scheduled" | "queued" | "running" | "succeeded" | "failed" | "paused" | "cancelled" | "deleted";
export type ProactiveTaskKind = "scheduled" | "monitoring";

export type ProactiveCadence = {
	readonly unit: "hours" | "days" | "weeks" | "months" | "years";
	readonly interval: number;
};

export type ProactiveTask = {
	readonly id: string;
	readonly kind?: ProactiveTaskKind;
	readonly request: string;
	readonly mode: TaskMode;
	readonly runAt?: string;
	readonly cadence?: ProactiveCadence;
	readonly timeZone?: string;
	readonly state: ProactiveTaskState;
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly nextOccurrenceId?: string;
	readonly pausedUntil?: string;
	readonly conversationId?: string;
	readonly summary?: string;
	readonly sources: readonly TaskSource[];
	readonly failure?: string;
	readonly needsAttention?: boolean;
	readonly quietPeriodMs?: number;
	readonly notifications?: readonly ProactiveNotification[];
	readonly pendingNotificationCount?: number;
	readonly fileReferences?: readonly TaskFileReference[];
};

export type ProactiveNotification = {
	readonly id: string;
	readonly createdAt: string;
	readonly summary: string;
	readonly occurrenceIds: readonly string[];
};

export type CreateProactiveTaskRequest = {
	readonly requestId: string;
	readonly request: string;
	readonly mode?: TaskMode;
	readonly kind?: ProactiveTaskKind;
	readonly runAt?: string;
	readonly cadence?: ProactiveCadence;
	readonly timeZone?: string;
	readonly quietPeriodMs?: number;
	readonly fileReferences?: readonly TaskFileReference[];
};

export type ProactiveSourceEventRequest = {
	readonly source: string;
	readonly eventId: string;
	readonly content: string;
};

export type ProactiveOccurrence = {
	readonly id: string;
	readonly scheduledAt: string;
	readonly startedAt: string;
	readonly completedAt: string;
	readonly state: "succeeded" | "failed" | "cancelled";
	readonly conversationId: string;
	readonly summary?: string;
	readonly sources: readonly TaskSource[];
	readonly failure?: string;
	readonly settings?: ProactiveTaskSettings;
};

export type ProactiveTaskSettings = {
	readonly request: string;
	readonly kind: ProactiveTaskKind;
	readonly runAt?: string;
	readonly cadence?: ProactiveCadence;
	readonly timeZone?: string;
	readonly quietPeriodMs: number;
	readonly fileReferences: TaskFileReference[];
};

export type ProactiveTaskHistoryEntry = {
	readonly taskId: string;
	readonly task: ProactiveTask;
	readonly occurrence: ProactiveOccurrence;
};

export type UpdateProactiveTaskRequest = {
	readonly request: string;
	readonly runAt?: string;
	readonly cadence?: ProactiveCadence | null;
	readonly timeZone?: string;
	readonly quietPeriodMs?: number;
};

export type ApiError = {
	readonly error: string;
};
