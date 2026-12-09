# Personal Agent Product

This context defines product-facing language for the PC-first personal agent and its integrations.

## Capabilities and catalogs

**Agent core**:
The personal agent's minimal product layer for conversation and the agent loop, task and session management, persistence and memory, and the general mechanisms for discovering, invoking, configuring, and governing capabilities.
_Avoid_: base plugin

**Harness**:
The outer runtime that resolves model requests, applies parameter and permission rules, executes capabilities, and returns results; the model interprets, selects, and generates, while the harness performs operations.
_Avoid_: model runtime

**Capability**:
A reusable unit of functionality the agent can invoke, implemented as a tool, plugin, extension, MCP integration, or skill. It has a stable unique ID separate from its display name and can be referenced by multiple capability packages.
_Avoid_: feature

**Capability package**:
A user-installable set of capabilities needed for one user-facing function. Each package has a stable unique ID separate from its display name, and may reference capabilities shared with other packages. It is enabled after installation subject to required source authorization or missing user information, and may include a dedicated settings page or interface.
_Avoid_: tool bundle, MCP package

**Capability registration**:
The post-approval catalog step that validates a package's source and manifest, records it, and assigns stable IDs; metadata may be checked before approval without registering the package.

**Capability installation**:
The user-approved retrieval of a package and its dependencies, including only the package-declared installation and verification steps; installation does not execute task functionality.

**Capability invocation**:
Harness-mediated execution of an installed capability after a user selects it or the agent selects it for a specific task.

**Capability operation declaration**:
A capability's baseline declaration of the operations it needs; it informs effective permissions, which the product determines from applicable rules and user settings or parameters.
_Avoid_: permission grant

**Capability package search**:
A core discovery operation that finds installed user-facing capability packages when the agent needs a workflow for a task.

**Capability search**:
A core discovery operation that finds installed reusable capabilities the agent can call after it understands the task workflow, including capabilities not fully visible in the prompt catalog.

**Capability catalog**:
The unified UI directory for browsing capability packages from product-maintainer-selected external markets and approving their installation.

**Market adapter**:
A source-specific integration that presents an external market's package listings and installation source through the capability catalog.

## Proactive tasks

**Proactive task**:
A user-created task definition that runs once, runs on a schedule, or monitors for new events; recurring and monitoring tasks remain active until paused or deleted.
_Avoid_: recurring run, background job

**Task schedule**:
The per-task cadence for scheduled execution, expressed in hours, days, weeks, months, or years.

**Scheduled occurrence**:
One scheduled execution of a proactive task at its configured execution time; if an earlier occurrence or its retries are still running, the due occurrence is skipped rather than run concurrently or queued.

**Trigger event**:
An input that may cause a proactive task to act, such as a scheduled check or a newly observed item from a source.

**Task pause**:
A temporary state in which a proactive task keeps its configuration and progress but stops acting on new trigger events until its configured resume time or manual resumption.

**Task cancellation**:
The user's decision to skip one scheduled occurrence; canceling an in-progress occurrence stops that occurrence without disabling its recurring task, retains prior execution records, and appends a canceled record.

**Task deletion**:
The user's decision to stop a proactive task and permanently remove its definition, execution history, and dedicated conversation. This applies to scheduled and monitoring tasks.

**Execution history**:
The record of a proactive task's completed, attempted, or canceled executions, retained only while the task exists and removed with it; an individual execution cannot be deleted while its task remains.

**Session archive**:
The durable record of a session's conversation history, configuration, and metadata, including content included in model requests.

**Conversation title**:
A short label for finding a conversation in the recent-conversations list; it starts as a summary of the first user request and may be renamed by the user.
_Avoid_: preview, conversation summary

**Execution step**:
A concise, user-visible record of a meaningful activity or state change during one agent task, such as thinking, invoking a capability, waiting for approval or a PC, and receiving a result.
_Avoid_: chain of thought, internal reasoning

**Context management**:
The selection and handling of information included in a model request; source data that has not been included in a request may be fetched again instead of being part of the session archive.

**Notification preferences**:
Per-task user settings for the task schedule and quiet periods; notify after an execution with a result or meaningful change, while executions with no change remain silent.

**Quiet period**:
A user-configured time window during which routine task notifications are held and combined into a summary for delivery after the window ends.

## Sources and authority

**External source**:
A service, application, or public web source from which the personal agent receives information or performs an operation.

**Connected source**:
An external source made available to the personal agent through an API, supported connector, or user-authenticated session.

**Source authorization**:
The API grant or authenticated session that sets the maximum data and operations technically available from a connected source.
_Avoid_: execution permission

**Execution permission**:
A product rule that defines which operations a function may perform autonomously and which require user approval.
_Avoid_: data access permission, authorization

## Devices and delegated work

**Cloud coordinator**:
The cloud agent that owns the overall task, selects delegated operations, interprets their results, and decides what to do next.

**PC command**:
A shell command selected by the cloud coordinator, authorized before dispatch, and tracked by a stable command ID through execution and result delivery.

**PC companion**:
An installed PC-side process that connects the owner's computer to the cloud personal agent and executes authorized PC commands.
_Avoid_: PC UI, browser client

**PC command result**:
The command's known execution state, output, and error information returned to the cloud agent so it can choose the next step.

**PC process ID**:
A stable handle distinct from the command ID for following a shell process after its initial command call returns, including checking state, receiving output, and submitting approved input.

**Device online**:
A registered device is online when it is connected and able to receive work for its currently authorized capabilities.

**Device-specific task**:
A task that requires a capability available only on a particular owner device; it remains part of the cloud-owned task until that capability can be used.
_Avoid_: local task
