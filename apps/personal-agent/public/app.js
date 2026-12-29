const taskList = document.querySelector("#task-list");
const taskTreeWorkers = document.querySelector("#task-tree-workers");
const taskTreeFlat = document.querySelector("#task-tree-flat");
const workerMenuTrigger = document.querySelector("#worker-menu-trigger");
const workerMenuPopup = document.querySelector("#worker-menu-popup");
const workerContextPanel = document.querySelector("#worker-context-panel");
const workerContextTitle = document.querySelector("#worker-context-title");
const workerContextStatus = document.querySelector("#worker-context-status");
const workerContextContent = document.querySelector("#worker-context-content");
const workerContextResizer = document.querySelector("#worker-context-resizer");
const workerTaskForm = document.querySelector("#worker-task-form");
const workerRequestInput = document.querySelector("#worker-task-request");
const workerFormMessage = document.querySelector("#worker-form-message");
const workerCharCount = document.querySelector("#worker-char-count");
const workerSubmitButton = document.querySelector("#worker-submit-task");
const workerPluginPicker = document.querySelector("#worker-plugin-picker");
const workerPluginMenu = document.querySelector("#worker-plugin-menu");
const workerPermissionModeTrigger = document.querySelector("#worker-permission-mode-trigger");
const workerPermissionModeMenu = document.querySelector("#worker-composer-permission-menu");
const sidebarResizer = document.querySelector("#sidebar-resizer");
const conversationContent = document.querySelector("#conversation-content");
const conversationScroll = document.querySelector("#conversation-scroll");
const conversationTurnRail = document.querySelector("#conversation-turn-rail");
const conversationTurnTicks = document.querySelector("#conversation-turn-ticks");
const conversationTurnPreview = document.querySelector("#conversation-turn-preview");
const conversationTurnPreviewUser = document.querySelector("#conversation-turn-preview-user");
const conversationTurnPreviewReply = document.querySelector("#conversation-turn-preview-reply");
const jumpToConversationBottom = document.querySelector("#jump-to-conversation-bottom");
const jumpToWorkerBottom = document.querySelector("#jump-to-worker-bottom");
const currentConversationTitle = document.querySelector("#current-conversation-title");
const taskForm = document.querySelector("#task-form");
const requestInput = document.querySelector("#task-request");
const formMessage = document.querySelector("#form-message");
const submitButton = document.querySelector("#submit-task");
const renameConversationDialog = document.querySelector("#rename-conversation-dialog");
const renameConversationForm = document.querySelector("#rename-conversation-form");
const renameConversationInput = document.querySelector("#rename-conversation-title");
const renameConversationError = document.querySelector("#rename-conversation-error");
const saveConversationTitleButton = document.querySelector("#save-conversation-title");
const cancelConversationTitleButton = document.querySelector("#cancel-conversation-title");
const charCount = document.querySelector("#char-count");
const connectionStatus = document.querySelector("#connection-status");
const proactiveForm = document.querySelector("#proactive-task-form");
const proactiveCreateDialog = document.querySelector("#proactive-create-dialog");
const proactiveRequestInput = document.querySelector("#proactive-request");
const proactiveRunAtInput = document.querySelector("#proactive-run-at");
const proactiveScheduleKind = document.querySelector("#proactive-schedule-kind");
const proactiveCadenceControls = document.querySelector("#proactive-cadence-controls");
const proactiveCadenceInterval = document.querySelector("#proactive-cadence-interval");
const proactiveCadenceUnit = document.querySelector("#proactive-cadence-unit");
const proactiveCadenceHelp = document.querySelector("#proactive-cadence-help");
const proactiveQuietPeriodInput = document.querySelector("#proactive-quiet-period");
const proactiveTaskList = document.querySelector("#proactive-task-list");
const proactiveHistoryOccurrenceList = document.querySelector("#proactive-history-occurrence-list");
const proactiveTaskDetail = document.querySelector("#proactive-task-detail");
const proactiveComposerSlot = document.querySelector("#proactive-composer-slot");
const taskComposerDock = document.querySelector(".chat-view .composer-dock");
const workerContextComposerDock = workerContextPanel.querySelector(".worker-context-composer-dock");
const proactiveNavCount = document.querySelector("#proactive-nav-count");
const proactiveLoadMessage = document.querySelector("#proactive-load-message");
const proactiveFormMessage = document.querySelector("#proactive-form-message");
const proactiveSubmitButton = document.querySelector("#proactive-submit");
const proactiveTaskEditor = document.querySelector("#proactive-task-editor");
const proactiveTaskEditorForm = document.querySelector("#proactive-task-editor-form");
const proactiveTaskEditorMessage = document.querySelector("#proactive-task-editor-message");
const proactiveEditRequest = document.querySelector("#proactive-edit-request");
const proactiveEditScheduleFields = document.querySelector("#proactive-edit-schedule-fields");
const proactiveEditRunAt = document.querySelector("#proactive-edit-run-at");
const proactiveEditScheduleKind = document.querySelector("#proactive-edit-schedule-kind");
const proactiveEditCadenceControls = document.querySelector("#proactive-edit-cadence-controls");
const proactiveEditCadenceInterval = document.querySelector("#proactive-edit-cadence-interval");
const proactiveEditCadenceUnit = document.querySelector("#proactive-edit-cadence-unit");
const proactiveEditQuietPeriod = document.querySelector("#proactive-edit-quiet-period");
const capabilityPackageList = document.querySelector("#capability-package-list");
const capabilityLoadMessage = document.querySelector("#capability-load-message");
const capabilityImportDialog = document.querySelector("#capability-import-dialog");
const capabilityImportMessage = document.querySelector("#capability-import-message");
const capabilityMarketSelect = document.querySelector("#capability-market-select");
const capabilityMarketPackages = document.querySelector("#capability-market-packages");
const capabilityPackageZip = document.querySelector("#capability-package-zip");
const preflightCapabilityUploadButton = document.querySelector("#preflight-capability-upload");
const capabilityInstallDialog = document.querySelector("#capability-install-dialog");
const capabilityInstallForm = document.querySelector("#capability-install-form");
const capabilityInstallPlan = document.querySelector("#capability-install-plan");
const capabilityInstallError = document.querySelector("#capability-install-error");
const capabilitySettingsDialog = document.querySelector("#capability-settings-dialog");
const capabilitySettingsFrame = document.querySelector("#capability-settings-frame");
const closeCapabilitySettingsButton = document.querySelector("#close-capability-settings");
const capabilitySettingsStatus = document.querySelector("#capability-settings-status");
const accountDeleteDialog = document.querySelector("#account-delete-dialog");
const accountDeleteConfirmationInput = document.querySelector("#account-delete-confirmation");
const accountDeleteSubmitButton = document.querySelector("#confirm-account-delete");
const accountDeleteError = document.querySelector("#account-delete-error");
let accountDeleteSubmitting = false;
let capabilitySettingsNonce;
let capabilitySettingsFrameLoadVersion = 0;
let capabilitySettingsFrameReady = false;
let capabilitySettingsFrameLoaded = false;
let capabilitySettingsReadyNonce;
let capabilitySettingsReadyPort;
let capabilitySettingsBridgePort;
const views = {
	chat: document.querySelector("#chat-view"),
	proactive: document.querySelector("#proactive-view"),
	plugins: document.querySelector("#plugins-view"),
	settings: document.querySelector("#settings-view"),
	memories: document.querySelector("#memories-view"),
};

let tasks = [];
let coordinatorOverview;
let coordinatorOverviewLoaded = false;
let coordinatorOverviewLoadingConversationId;
let mainConversationEntries = [];
let allConversationEntries = [];
let onboardingStep = 0;
const onboardingDraft = { agentName: "Cooky", userName: "", languages: ["中文为主"], agentNameOther: "", userNameOther: "", otherLanguage: "" };
let taskTreeView = "workers";
let selectedWorkerContextTaskId;
let proactiveTasks = [];
let proactiveHistoryEntries = [];
let proactiveHistoryRefreshing = false;
let selectedProactiveEditorTaskId;
let selectedProactiveEditorSettings;
let pendingApprovals = [];
let pendingClarifications = [];
let editingConnectionKind = "model";
const initialQuery = new URLSearchParams(location.search);
const requestedView = initialQuery.get("view");
let activeView = requestedView === "settings" || requestedView === "plugins" || requestedView === "proactive" || requestedView === "memories" ? requestedView : requestedView === "capabilities" ? "plugins" : "chat";
let selectedConversationId = initialQuery.get("conversation") ?? (initialQuery.has("task") ? null : activeView === "chat" ? "coordinator-overview" : null);
let lastRenderedConversationId;
let conversationScrollRevision = 0;
let conversationSelectionInitialized = selectedConversationId !== null || initialQuery.has("task");
const initialProactiveTask = initialQuery.get("proactiveTask");
let proactiveScreen = initialProactiveTask === "create" ? "create" : initialProactiveTask === "history" ? "history" : initialProactiveTask ? "detail" : "home";
let selectedProactiveTaskId = proactiveScreen === "detail" ? initialProactiveTask : undefined;
const legacyTaskId = initialQuery.get("task");
let eventStream;
let workerContextEventStream;
let streamedWorkerContextConversationId;
const expandedProgressTaskIds = new Set();
let streamedConversationId;
let pollTimer;
let listRefreshing = false;
let taskListRefreshPromise;
let initialMainConversationLoadSettled = false;
const pendingSubmissionKey = "pi.personal-agent.pending-submission";
const pendingSubmissionFollowNavigationKey = "pi.personal-agent.pending-submission-follow-navigation";
let pendingSubmission = readPendingSubmission();
let pendingSubmissionShouldFollowNavigation = localStorage.getItem(pendingSubmissionFollowNavigationKey) !== "false";
const pendingSubmissionSending = new Set();
const conversationTurnOrders = new Map();
// Keep the submission's navigation context across retries so late responses cannot reopen an old conversation.
let conversationNavigationVersion = 0;
let pendingSubmissionNavigationVersion = conversationNavigationVersion;
let pendingRetryTimer;
let pendingRetryDelay = 1000;
let proactiveEventStream;
let proactivePollTimer;
let proactiveListRefreshing = false;
let proactiveSubmissionSending = false;
let proactiveHistoryLoadSequence = 0;
const proactiveLifecyclePending = new Set();
const proactiveLifecycleFeedback = new Map();
const pendingProactiveSubmissionKey = "pi.personal-agent.pending-proactive-submission";
let pendingProactiveSubmission = readPendingProactiveSubmission();
let pendingProactiveRetryTimer;
let pendingProactiveRetryDelay = 1000;
let searchEnabled = false;
let searchServiceReady = false;
let permissionModeSaveVersion = 0;
let pendingCapabilityInstallation;
let capabilityMarkets = [];
let pendingMemoryProposals = [];
const memoryProposalCard = document.querySelector("#memory-proposal-card");
const memoryList = document.querySelector("#memory-list");
const memoryCategories = document.querySelector("#memory-categories");
const memoryCreateDialog = document.querySelector("#memory-create-dialog");
let loadedMemories = [];
let selectedMemoryCategory = "all";
const builtInMemoryCategories = [
	{ category: "preferences", label: "偏好" },
	{ category: "about-user", label: "个人信息" },
	{ category: "work-rules", label: "工作规则" },
];

const sidebarWidthStorageKey = "pi.personal-agent.sidebar-width";
const workerContextWidthStorageKey = "pi.personal-agent.worker-context-width";
const sidebarWidthMinimum = 210;
const sidebarWidthMaximum = 480;
const workerContextWidthMinimum = 330;
const workerContextWidthMaximum = 840;
const savedSidebarWidth = Number(localStorage.getItem(sidebarWidthStorageKey));
const savedWorkerContextWidth = Number(localStorage.getItem(workerContextWidthStorageKey));

function setSidebarWidth(width) {
	const maximum = Math.min(sidebarWidthMaximum, Math.floor(window.innerWidth * 0.45));
	const clampedWidth = Math.round(Math.max(sidebarWidthMinimum, Math.min(maximum, width)));
	document.documentElement.style.setProperty("--sidebar-width", `${clampedWidth}px`);
	sidebarResizer.setAttribute("aria-valuemax", String(maximum));
	sidebarResizer.setAttribute("aria-valuenow", String(clampedWidth));
	localStorage.setItem(sidebarWidthStorageKey, String(clampedWidth));
}

function setWorkerContextWidth(width) {
	const viewportRatio = window.innerWidth <= 700 ? 0.92 : 0.65;
	const maximum = Math.min(workerContextWidthMaximum, Math.floor(window.innerWidth * viewportRatio));
	const minimum = Math.min(workerContextWidthMinimum, maximum);
	const clampedWidth = Math.round(Math.max(minimum, Math.min(maximum, width)));
	document.documentElement.style.setProperty("--worker-context-width", `${clampedWidth}px`);
	workerContextResizer.setAttribute("aria-valuemin", String(minimum));
	workerContextResizer.setAttribute("aria-valuemax", String(maximum));
	workerContextResizer.setAttribute("aria-valuenow", String(clampedWidth));
	localStorage.setItem(workerContextWidthStorageKey, String(clampedWidth));
}

function defaultWorkerContextWidth() {
	if (window.innerWidth <= 700) return Math.floor(window.innerWidth * 0.92);
	if (window.innerWidth <= 1000) return Math.min(Math.floor(window.innerWidth * 0.46), 420);
	return Math.floor(document.querySelector("#main-content").clientWidth * 0.34);
}

if (Number.isFinite(savedSidebarWidth) && savedSidebarWidth > 0) setSidebarWidth(savedSidebarWidth);
setWorkerContextWidth(Number.isFinite(savedWorkerContextWidth) && savedWorkerContextWidth > 0 ? savedWorkerContextWidth : defaultWorkerContextWidth());

sidebarResizer.addEventListener("pointerdown", (event) => {
	if (event.button !== 0) return;
	sidebarResizer.setPointerCapture(event.pointerId);
	sidebarResizer.classList.add("is-dragging");
	setSidebarWidth(event.clientX);
});
sidebarResizer.addEventListener("pointermove", (event) => {
	if (sidebarResizer.hasPointerCapture(event.pointerId)) setSidebarWidth(event.clientX);
});
sidebarResizer.addEventListener("pointerup", (event) => {
	if (!sidebarResizer.hasPointerCapture(event.pointerId)) return;
	sidebarResizer.releasePointerCapture(event.pointerId);
	sidebarResizer.classList.remove("is-dragging");
});
sidebarResizer.addEventListener("pointercancel", () => sidebarResizer.classList.remove("is-dragging"));
sidebarResizer.addEventListener("keydown", (event) => {
	const currentWidth = Number(sidebarResizer.getAttribute("aria-valuenow"));
	if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
		event.preventDefault();
		setSidebarWidth(currentWidth + (event.key === "ArrowRight" ? 12 : -12));
	} else if (event.key === "Home" || event.key === "End") {
		event.preventDefault();
		setSidebarWidth(event.key === "Home" ? sidebarWidthMinimum : sidebarWidthMaximum);
	}
});
workerContextResizer.addEventListener("pointerdown", (event) => {
	if (event.button !== 0) return;
	workerContextResizer.setPointerCapture(event.pointerId);
	workerContextResizer.classList.add("is-dragging");
	setWorkerContextWidth(workerContextPanel.getBoundingClientRect().right - event.clientX);
});
workerContextResizer.addEventListener("pointermove", (event) => {
	if (workerContextResizer.hasPointerCapture(event.pointerId)) setWorkerContextWidth(workerContextPanel.getBoundingClientRect().right - event.clientX);
});
workerContextResizer.addEventListener("pointerup", (event) => {
	if (!workerContextResizer.hasPointerCapture(event.pointerId)) return;
	workerContextResizer.releasePointerCapture(event.pointerId);
	workerContextResizer.classList.remove("is-dragging");
});
workerContextResizer.addEventListener("pointercancel", () => workerContextResizer.classList.remove("is-dragging"));
workerContextResizer.addEventListener("keydown", (event) => {
	const currentWidth = Number(workerContextResizer.getAttribute("aria-valuenow"));
	if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
		event.preventDefault();
		setWorkerContextWidth(currentWidth + (event.key === "ArrowRight" ? 12 : -12));
	} else if (event.key === "Home" || event.key === "End") {
		event.preventDefault();
		setWorkerContextWidth(event.key === "Home" ? workerContextWidthMinimum : workerContextWidthMaximum);
	}
});
window.addEventListener("resize", () => {
	setSidebarWidth(Number(sidebarResizer.getAttribute("aria-valuenow")));
	setWorkerContextWidth(Number(workerContextResizer.getAttribute("aria-valuenow")));
});

if (pendingSubmission?.conversationId === undefined || pendingSubmission.conversationId === selectedConversationId) requestInput.value = pendingSubmission?.request ?? "";
if (pendingProactiveSubmission) {
	proactiveRequestInput.value = pendingProactiveSubmission.request;
	proactiveRunAtInput.value = pendingProactiveSubmission.runAt ? localDateTimeInputValue(pendingProactiveSubmission.runAt) : "";
	if (pendingProactiveSubmission.kind === "monitoring") proactiveScheduleKind.value = "monitoring";
	if (pendingProactiveSubmission.cadence) {
		proactiveScheduleKind.value = "recurring";
		proactiveCadenceInterval.value = String(pendingProactiveSubmission.cadence.interval);
		proactiveCadenceUnit.value = pendingProactiveSubmission.cadence.unit;
	}
	proactiveFormMessage.textContent = "正在恢复待提交的主动任务…";
}

const stateLabels = { queued: "已接收", running: "处理中", succeeded: "已完成", failed: "未完成" };
const proactiveStateLabels = { scheduled: "待执行", queued: "已接收", running: "处理中", succeeded: "已完成", failed: "未完成", paused: "已暂停", cancelled: "已取消", deleted: "已删除" };
const cadenceUnitLabels = { hours: "小时", days: "天", weeks: "周", months: "个月", years: "年" };

function setConnection(connected, message) {
	for (const status of document.querySelectorAll(".connection-indicator")) {
		status.classList.toggle("is-offline", !connected);
		status.querySelector("span:last-child").textContent = message;
	}
}

function updateUrlState(mode) {
	const url = new URL(location.href);
	if (activeView === "chat") url.searchParams.delete("view");
	else url.searchParams.set("view", activeView);
	url.searchParams.delete("task");
	if (activeView === "proactive" && proactiveScreen === "create") url.searchParams.set("proactiveTask", "create");
	else if (activeView === "proactive" && proactiveScreen === "history") url.searchParams.set("proactiveTask", "history");
	else if (activeView === "proactive" && proactiveScreen === "detail" && selectedProactiveTaskId !== undefined)
		url.searchParams.set("proactiveTask", selectedProactiveTaskId);
	else url.searchParams.delete("proactiveTask");
	if (selectedConversationId) url.searchParams.set("conversation", selectedConversationId);
	else url.searchParams.delete("conversation");
	if (url.href === location.href) return;
	if (mode === "push") history.pushState(null, "", url);
	else history.replaceState(null, "", url);
}

function showView(name, historyMode = "push") {
	if (historyMode !== "restore") {
		conversationSelectionInitialized = true;
		conversationNavigationVersion++;
	}
	activeView = name;
	for (const [key, view] of Object.entries(views)) view.hidden = key !== name;
	if (name === "proactive" && proactiveScreen === "detail") proactiveComposerSlot.append(taskComposerDock);
	else views.chat.append(taskComposerDock);
	for (const button of document.querySelectorAll("[data-view]")) {
		const active = button.dataset.view === name;
		button.classList.toggle("is-active", active);
		if (active) button.setAttribute("aria-current", "page");
		else button.removeAttribute("aria-current");
	}
	document.querySelector("#main-content").focus({ preventScroll: true });
	document.querySelector("#sidebar-scrim").hidden = true;
	document.querySelector(".sidebar").classList.remove("is-open");
	if (historyMode !== "restore") updateUrlState(historyMode);
}

function navigateProactive(screen, taskId) {
	proactiveScreen = screen;
	selectedProactiveTaskId = screen === "detail" ? taskId : undefined;
	if (screen === "detail") {
		const task = proactiveTasks.find((item) => item.id === taskId);
		selectedConversationId = task?.conversationId ?? null;
	} else selectedConversationId = null;
	if (screen === "create") setProactiveRunAtMinimum();
	if (screen === "history") void loadProactiveHistoryEntries();
	renderProactiveTasks();
	showView("proactive");
}

function dateLabel(value) {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "刚刚";
	return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

function localDateTimeLabel(value) {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "时间不可用";
	return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

function messageTimestamp(value) {
	const time = document.createElement("time");
	time.className = "message-time";
	time.dateTime = value;
	time.textContent = localDateTimeLabel(value);
	return time;
}

function setProactiveRunAtMinimum() {
	const localNow = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000);
	proactiveRunAtInput.min = localNow.toISOString().slice(0, 16);
}

function localDateTimeInputValue(value) {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function localTimeZone() {
	return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

const markdown = window.markdownit({
	html: false,
	linkify: true,
	validateLink: (url) => {
		try {
			const parsed = new URL(url);
			return parsed.protocol === "https:" || parsed.protocol === "http:";
		} catch {
			return false;
		}
	},
});

function renderMarkdown(content) {
	const template = document.createElement("template");
	template.content.append(document.createRange().createContextualFragment(markdown.render(content).trimEnd()));
	for (const link of template.content.querySelectorAll("a")) {
		link.target = "_blank";
		link.rel = "noopener noreferrer";
	}
	return template.content;
}

function renderProactiveTasks() {
	proactiveTaskList.replaceChildren();
	const allTasks = proactiveTasks.filter((task) => task.state !== "deleted")
		.sort((left, right) => (left.runAt ?? left.createdAt).localeCompare(right.runAt ?? right.createdAt));
	const activeTasks = allTasks.filter(isActiveProactiveTask);
	proactiveNavCount.textContent = activeTasks.length ? String(activeTasks.length) : "";
	proactiveNavCount.hidden = activeTasks.length === 0;
	document.querySelector("#proactive-active-count").textContent = String(activeTasks.length);
	document.querySelector("#proactive-summary-active").textContent = `${activeTasks.length} 个`;
	document.querySelector("#proactive-summary-recurring").textContent = `${activeTasks.filter((task) => task.cadence !== undefined).length} 个`;
	document.querySelector("#proactive-summary-monitoring").textContent = `${activeTasks.filter((task) => task.kind === "monitoring").length} 个`;
	document.querySelector("#proactive-summary-history").textContent = `${proactiveHistoryEntries.length} 条`;
	document.querySelector("#proactive-history-tab-count").textContent = String(proactiveHistoryEntries.length);
	if (activeTasks.length === 0) {
		const empty = document.createElement("p");
		empty.className = "proactive-empty proactive-history-empty";
		empty.textContent = "目前没有未完成的任务。可以添加一次提醒、重复计划或持续监控。";
		proactiveTaskList.append(empty);
	} else {
		const today = new Date();
		const todayTasks = activeTasks.filter((task) => !task.runAt || new Date(task.runAt).toDateString() === today.toDateString());
		const laterTasks = activeTasks.filter((task) => task.runAt && new Date(task.runAt).toDateString() !== today.toDateString());
		if (todayTasks.length > 0) appendProactiveTaskGroup(proactiveTaskList, "今天", todayTasks);
		if (laterTasks.length > 0) appendProactiveTaskGroup(proactiveTaskList, "之后", laterTasks);
	}
	if (proactiveScreen === "history") {
		renderProactiveHistoryEntries();
		if (!proactiveHistoryRefreshing) void loadProactiveHistoryEntries();
	}
	const home = document.querySelector("#proactive-home-screen");
	const pageScroll = document.querySelector(".proactive-page-scroll");
	const pageContent = document.querySelector(".proactive-page-content");
	const createScreen = document.querySelector("#proactive-create-screen");
	const historyScreen = document.querySelector("#proactive-history-screen");
	const detailScreen = document.querySelector("#proactive-detail-screen");
	home.hidden = proactiveScreen === "detail";
	pageScroll.hidden = proactiveScreen === "detail";
	pageContent.classList.toggle("is-history", proactiveScreen === "history");
	createScreen.hidden = proactiveScreen !== "create";
	if (proactiveScreen === "create" && !proactiveCreateDialog.open) proactiveCreateDialog.showModal();
	if (proactiveScreen !== "create" && proactiveCreateDialog.open) proactiveCreateDialog.close();
	historyScreen.hidden = proactiveScreen !== "history";
	document.querySelector("#proactive-active-tab").classList.toggle("is-active", proactiveScreen === "home");
	document.querySelector("#proactive-active-tab").setAttribute("aria-selected", String(proactiveScreen === "home"));
	document.querySelector("#proactive-history-tab").classList.toggle("is-active", proactiveScreen === "history");
	document.querySelector("#proactive-history-tab").setAttribute("aria-selected", String(proactiveScreen === "history"));
	document.querySelector(".proactive-schedule-layout").hidden = proactiveScreen === "history";
	detailScreen.hidden = proactiveScreen !== "detail";
	if (proactiveScreen !== "detail") return;
	const task = allTasks.find((item) => item.id === selectedProactiveTaskId);
	if (!task) {
		proactiveTaskDetail.replaceChildren();
		const loading = document.createElement("p");
		loading.className = "proactive-history-message";
		loading.textContent = "正在加载任务…";
		proactiveTaskDetail.append(loading);
		return;
	}
	void loadProactiveHistory(task, proactiveTaskDetail);
}

function appendProactiveTaskGroup(container, label, groupTasks) {
	const group = document.createElement("section");
	group.className = "proactive-day-group";
	const heading = document.createElement("h2");
	heading.className = "proactive-day-heading";
	heading.textContent = label;
	const timeline = document.createElement("div");
	timeline.className = "proactive-task-timeline";
	for (const task of groupTasks) timeline.append(createProactiveTaskEntry(task));
	group.append(heading, timeline);
	container.append(group);
}

function renderProactiveHistoryEntries() {
	proactiveHistoryOccurrenceList.replaceChildren();
	if (proactiveHistoryRefreshing && proactiveHistoryEntries.length === 0) {
		const loading = document.createElement("p");
		loading.className = "proactive-empty";
		loading.textContent = "正在加载执行记录…";
		proactiveHistoryOccurrenceList.append(loading);
		return;
	}
	if (proactiveHistoryEntries.length === 0) {
		const empty = document.createElement("p");
		empty.className = "proactive-empty";
		empty.textContent = "还没有已完成的任务记录。";
		proactiveHistoryOccurrenceList.append(empty);
		return;
	}
	let currentDate = "";
	for (const entry of proactiveHistoryEntries) {
		const completedAt = entry.occurrence.completedAt;
		const day = new Date(completedAt).toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
		if (day !== currentDate) {
			currentDate = day;
			const heading = document.createElement("h2");
			heading.className = "proactive-day-heading proactive-history-day-heading";
			heading.textContent = day;
			proactiveHistoryOccurrenceList.append(heading);
		}
		proactiveHistoryOccurrenceList.append(createProactiveHistoryEntry(entry));
	}
}

function createProactiveHistoryEntry(entry) {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "proactive-history-entry";
	button.dataset.proactiveTaskId = entry.taskId;
	button.setAttribute("aria-label", `${entry.task.request}，完成于 ${localDateTimeLabel(entry.occurrence.completedAt)}，查看任务设置`);
	const time = document.createElement("time");
	time.dateTime = entry.occurrence.completedAt;
	time.textContent = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(new Date(entry.occurrence.completedAt));
	const content = document.createElement("span");
	content.className = "proactive-history-entry-copy";
	const title = document.createElement("strong");
	title.textContent = entry.task.request;
	const result = document.createElement("span");
	result.textContent = entry.occurrence.summary || "任务已完成。点击查看任务设置。";
	const badge = document.createElement("small");
	badge.textContent = entry.task.kind === "monitoring" ? "持续监控" : entry.task.cadence ? "重复任务" : "单次任务";
	content.append(title, result, badge);
	button.append(time, content);
	button.addEventListener("click", () => {
		const task = proactiveTasks.find((item) => item.id === entry.taskId) ?? entry.task;
		openProactiveTaskEditor(task, entry.occurrence.settings ?? task);
	});
	return button;
}

function isActiveProactiveTask(task) {
	if (task.state === "cancelled") return false;
	return task.state !== "succeeded" || task.needsAttention === true || task.kind === "monitoring" || task.cadence !== undefined;
}

function createProactiveTaskEntry(task) {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "proactive-agenda-event";
	button.dataset.proactiveTaskId = task.id;
	button.setAttribute("aria-label", `${task.request}，${task.needsAttention ? "需要处理" : proactiveStateLabels[task.state]}，查看或编辑设置`);
	button.title = task.request;
	const time = document.createElement("time");
	if (task.runAt) {
		time.dateTime = task.runAt;
		time.textContent = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(new Date(task.runAt));
	} else time.textContent = "监控中";
	const copy = document.createElement("span");
	copy.className = "proactive-agenda-copy";
	const title = document.createElement("strong");
	title.textContent = task.request;
	const meta = document.createElement("span");
	meta.className = "proactive-agenda-meta";
	const type = document.createElement("span");
	type.className = "proactive-task-kind";
	type.textContent = task.kind === "monitoring" ? "持续监控" : task.cadence ? `${task.cadence.interval} ${cadenceUnitLabels[task.cadence.unit]}` : "单次提醒";
	const status = document.createElement("span");
	status.className = `proactive-task-status is-${task.state}`;
	status.textContent = task.needsAttention ? "需要处理" : proactiveStateLabels[task.state];
	meta.append(type, status);
	copy.append(title, meta);
	button.append(time, copy);
	button.addEventListener("click", () => openProactiveTaskEditor(task));
	const entry = document.createElement("div");
	entry.className = "proactive-task-entry";
	const cardRow = document.createElement("div");
	cardRow.className = "proactive-task-card-row";
	cardRow.append(button, createProactiveTaskMenu(task));
	entry.append(cardRow);
	const feedback = proactiveLifecycleFeedback.get(task.id);
	if (feedback) {
		const status = document.createElement("p");
		status.className = `proactive-action-message${feedback.error ? " is-error" : ""}`;
		status.setAttribute("role", feedback.error ? "alert" : "status");
		status.textContent = feedback.message;
		entry.append(status);
	}
	return entry;
}

function openProactiveTaskEditor(task, settings = task) {
	selectedProactiveEditorTaskId = task.id;
	selectedProactiveEditorSettings = settings;
	document.querySelector("#proactive-task-editor-title").textContent = settings.request.length > 48 ? `${settings.request.slice(0, 48)}…` : settings.request;
	document.querySelector("#proactive-task-editor-kind").textContent = settings.kind === "monitoring"
		? "持续监控 · 修改后用于后续监控事件"
		: settings.cadence ? `重复任务 · 每 ${settings.cadence.interval} ${cadenceUnitLabels[settings.cadence.unit]}` : "单次提醒 · 修改后将重新安排执行";
	proactiveEditRequest.value = settings.request;
	proactiveEditQuietPeriod.value = String(Math.floor((settings.quietPeriodMs ?? 0) / 60_000));
	const isMonitoring = settings.kind === "monitoring";
	proactiveEditScheduleFields.hidden = isMonitoring;
	proactiveEditRunAt.disabled = isMonitoring;
	proactiveEditScheduleKind.disabled = isMonitoring;
	proactiveEditRunAt.required = !isMonitoring;
	if (!isMonitoring) {
		proactiveEditRunAt.value = localDateTimeInputValue(settings.runAt ?? new Date().toISOString());
		proactiveEditRunAt.min = localDateTimeInputValue(new Date(Date.now() - 60_000).toISOString());
		proactiveEditScheduleKind.value = settings.cadence ? "recurring" : "once";
		proactiveEditCadenceInterval.value = String(settings.cadence?.interval ?? 1);
		proactiveEditCadenceUnit.value = settings.cadence?.unit ?? "days";
		setProactiveEditCadenceVisibility();
		document.querySelector("#proactive-edit-time-zone").textContent = `使用时区 ${settings.timeZone ?? localTimeZone()}`;
	}
	const fileReferences = document.querySelector("#proactive-edit-file-references");
	fileReferences.hidden = !settings.fileReferences?.length;
	fileReferences.textContent = settings.fileReferences?.length
		? `关联文件：${settings.fileReferences.map((reference) => reference.cloudPath ?? reference.pcPath ?? "未知路径").join("、")}`
		: "";
	document.querySelector("#proactive-task-open-chat").hidden = !task.conversationId;
	proactiveTaskEditorMessage.textContent = "";
	document.querySelector("#proactive-task-editor-save").disabled = false;
	proactiveTaskEditor.showModal();
}

function setProactiveEditCadenceVisibility() {
	const recurring = proactiveEditScheduleKind.value === "recurring";
	proactiveEditCadenceControls.hidden = !recurring;
	proactiveEditCadenceInterval.disabled = !recurring;
	proactiveEditCadenceUnit.disabled = !recurring;
}

async function loadProactiveHistoryEntries() {
	if (proactiveHistoryRefreshing) return;
	proactiveHistoryRefreshing = true;
	renderProactiveHistoryEntries();
	try {
		const entries = await readJson(await fetch("/api/proactive-tasks/history", { headers: { Accept: "application/json" } }));
		if (!Array.isArray(entries) || !entries.every(isProactiveTaskHistoryEntry)) throw new Error("服务返回的执行记录格式无效。");
		proactiveHistoryEntries = entries;
	} catch (error) {
		proactiveHistoryOccurrenceList.replaceChildren();
		const message = document.createElement("p");
		message.className = "proactive-empty proactive-history-error";
		message.setAttribute("role", "alert");
		message.textContent = error instanceof Error ? `无法加载任务执行记录：${error.message}` : "无法加载任务执行记录。";
		proactiveHistoryOccurrenceList.append(message);
	} finally {
		proactiveHistoryRefreshing = false;
		document.querySelector("#proactive-summary-history").textContent = `${proactiveHistoryEntries.length} 条`;
		document.querySelector("#proactive-history-tab-count").textContent = String(proactiveHistoryEntries.length);
		renderProactiveHistoryEntries();
	}
}

function isProactiveTaskHistoryEntry(value) {
	return value !== null && typeof value === "object" && typeof value.taskId === "string" && isProactiveTask(value.task) && isProactiveOccurrence(value.occurrence);
}

function createProactiveTaskMenu(task) {
	const menu = document.createElement("div");
	menu.className = "proactive-task-menu";
	const trigger = document.createElement("button");
	trigger.type = "button";
	trigger.className = "proactive-task-menu-trigger";
	trigger.setAttribute("aria-label", `${task.request} 的更多操作`);
	trigger.setAttribute("aria-haspopup", "menu");
	trigger.setAttribute("aria-expanded", "false");
	trigger.title = "更多操作";
	trigger.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r="1"/><circle cx="10" cy="10" r="1"/><circle cx="16" cy="10" r="1"/></svg>';
	const popup = document.createElement("div");
	popup.className = "proactive-task-menu-popup";
	popup.id = `proactive-task-menu-${task.id}`;
	popup.setAttribute("role", "menu");
	popup.hidden = true;
	trigger.setAttribute("aria-controls", popup.id);
	trigger.addEventListener("click", () => {
		popup.hidden = !popup.hidden;
		trigger.setAttribute("aria-expanded", String(!popup.hidden));
	});
	const pending = proactiveLifecyclePending.has(task.id);
	if (task.state === "scheduled") {
		const submenu = document.createElement("div");
		submenu.className = "proactive-task-submenu";
		const pauseTrigger = document.createElement("button");
		pauseTrigger.type = "button";
		pauseTrigger.className = "proactive-task-menu-item proactive-task-submenu-trigger";
		pauseTrigger.setAttribute("role", "menuitem");
		pauseTrigger.setAttribute("aria-haspopup", "true");
		pauseTrigger.setAttribute("aria-expanded", "false");
		pauseTrigger.textContent = "暂停任务";
		const panel = document.createElement("div");
		panel.className = "proactive-task-submenu-panel";
		panel.setAttribute("role", "group");
		panel.hidden = true;
		pauseTrigger.setAttribute("aria-controls", `proactive-task-pause-${task.id}`);
		panel.id = `proactive-task-pause-${task.id}`;
		const pauseLabel = document.createElement("label");
		pauseLabel.className = "proactive-pause-until";
		pauseLabel.textContent = "暂停到（留空则手动恢复）";
		const pauseUntil = document.createElement("input");
		pauseUntil.type = "datetime-local";
		pauseUntil.min = localDateTimeInputValue(new Date().toISOString());
		pauseUntil.disabled = pending;
		pauseLabel.append(pauseUntil);
		const actions = document.createElement("div");
		actions.className = "proactive-task-submenu-actions";
		const pause = createProactiveMenuAction("暂停", pending, () => {
			const resumeAt = pauseUntil.value ? new Date(pauseUntil.value) : undefined;
			if (resumeAt && (!Number.isFinite(resumeAt.getTime()) || resumeAt.getTime() <= Date.now())) {
				pauseUntil.setCustomValidity("请选择未来的恢复时间。");
				pauseUntil.reportValidity();
				return;
			}
			pauseUntil.setCustomValidity("");
			return performProactiveLifecycleAction(task, "pause", resumeAt?.toISOString());
		}, "pause");
		const skip = createProactiveMenuAction("跳过下一次", pending || !task.nextOccurrenceId, () =>
			performProactiveLifecycleAction(task, "cancel-occurrence", undefined, task.nextOccurrenceId), "skip");
		if (!task.nextOccurrenceId) skip.title = "当前没有可跳过的计划执行";
		actions.append(pause, skip);
		panel.append(pauseLabel, actions);
		const showPanel = () => {
			panel.hidden = false;
			pauseTrigger.setAttribute("aria-expanded", "true");
		};
		const hidePanel = () => {
			panel.hidden = true;
			pauseTrigger.setAttribute("aria-expanded", "false");
		};
		submenu.addEventListener("pointerenter", showPanel);
		submenu.addEventListener("pointerleave", () => {
			if (!submenu.contains(document.activeElement)) hidePanel();
		});
		submenu.addEventListener("focusin", showPanel);
		submenu.addEventListener("focusout", (event) => {
			if (!submenu.contains(event.relatedTarget)) hidePanel();
		});
		pauseTrigger.addEventListener("click", showPanel);
		submenu.append(pauseTrigger, panel);
		popup.append(submenu);
	} else if (task.state === "paused") {
		popup.append(createProactiveMenuAction("恢复任务", pending, () => performProactiveLifecycleAction(task, "resume"), "resume"));
	} else if (task.state === "queued" || task.state === "running") {
		const cancel = createProactiveMenuAction("取消当前执行", pending || !task.nextOccurrenceId, () =>
			performProactiveLifecycleAction(task, "cancel-occurrence", undefined, task.nextOccurrenceId), "cancel");
		if (!task.nextOccurrenceId) cancel.title = "当前没有可取消的执行";
		popup.append(cancel);
	}
	const remove = document.createElement("button");
	remove.type = "button";
	remove.className = "proactive-task-menu-item is-destructive";
	remove.dataset.proactiveAction = "delete";
	remove.setAttribute("role", "menuitem");
	remove.textContent = "删除定时任务";
	remove.disabled = proactiveLifecyclePending.has(task.id);
	remove.addEventListener("click", () => void performProactiveLifecycleAction(task, "delete"));
	popup.append(remove);
	menu.append(trigger, popup);
	return menu;
}

function createProactiveMenuAction(label, disabled, action, actionName) {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "proactive-task-menu-item";
	button.setAttribute("role", "menuitem");
	if (actionName) button.dataset.proactiveAction = actionName;
	button.textContent = label;
	button.disabled = disabled;
	button.addEventListener("click", () => void action());
	return button;
}

async function performProactiveLifecycleAction(task, action, resumeAt, occurrenceId) {
	if (proactiveLifecyclePending.has(task.id)) return;
	if (action === "cancel-occurrence" && !occurrenceId) return;
	proactiveLifecyclePending.add(task.id);
	proactiveLifecycleFeedback.set(task.id, { message: "正在更新任务…", error: false });
	renderProactiveTasks();
	let path = `/api/proactive-tasks/${encodeURIComponent(task.id)}`;
	let method = "POST";
	let body;
	if (action === "pause" && resumeAt) body = JSON.stringify({ resumeAt });
	if (action === "resume") path += "/resume";
	if (action === "pause") path += "/pause";
	if (action === "cancel-occurrence") path += "/cancel";
	if (action === "delete") method = "DELETE";
	try {
		const response = await fetch(path, {
			method,
			...(body === undefined ? {} : { headers: { "Content-Type": "application/json", Accept: "application/json" }, body }),
		});
		const updated = await readJson(response);
		if (!isProactiveTask(updated)) throw new Error("服务未返回更新后的任务状态。");
		updateProactiveTask(updated);
		proactiveLifecycleFeedback.set(task.id, { message: "任务状态已更新。", error: false });
	} catch (error) {
		proactiveLifecycleFeedback.set(task.id, {
			message: error instanceof Error ? error.message : "无法更新任务状态。",
			error: true,
		});
	} finally {
		proactiveLifecyclePending.delete(task.id);
		renderProactiveTasks();
	}
}

async function loadProactiveHistory(task, content) {
	const taskId = task.id;
	const loadSequence = ++proactiveHistoryLoadSequence;
	const renderedHistory = content.querySelector(".proactive-history-messages");
	if (!renderedHistory || renderedHistory.dataset.taskId !== taskId) {
		content.replaceChildren();
		const loading = document.createElement("p");
		loading.className = "proactive-history-message";
		loading.setAttribute("role", "status");
		loading.textContent = "正在加载运行记录…";
		content.append(loading);
	}
	try {
		const history = await readJson(await fetch(`/api/proactive-tasks/${encodeURIComponent(taskId)}/history`, {
			headers: { Accept: "application/json" },
		}));
		if (!Array.isArray(history) || !history.every(isProactiveOccurrence))
			throw new Error("服务返回的运行记录格式无效。");
		if (loadSequence !== proactiveHistoryLoadSequence || proactiveScreen !== "detail" || selectedProactiveTaskId !== taskId) return;
		renderProactiveHistory(content, history, task);
		requestAnimationFrame(() => {
			if (proactiveScreen === "detail" && selectedProactiveTaskId === taskId)
				conversationScroll.scrollTop = conversationScroll.scrollHeight;
		});
	} catch (error) {
		if (loadSequence !== proactiveHistoryLoadSequence || proactiveScreen !== "detail" || selectedProactiveTaskId !== taskId) return;
		const message = document.createElement("p");
		message.className = "proactive-history-message proactive-history-error";
		message.setAttribute("role", "status");
		message.textContent = error instanceof Error ? `${error.message}。返回任务列表后重新打开该任务可重试。` : "无法加载运行记录。返回任务列表后重新打开该任务可重试。";
		content.replaceChildren(message);
	}
}

function isProactiveOccurrence(value) {
	return value !== null && typeof value === "object" &&
		typeof value.id === "string" && typeof value.scheduledAt === "string" && typeof value.state === "string" &&
		(value.startedAt === undefined || typeof value.startedAt === "string") &&
		(value.completedAt === undefined || typeof value.completedAt === "string") &&
		(value.summary === undefined || typeof value.summary === "string") &&
		(value.failure === undefined || typeof value.failure === "string") &&
		(value.needsAttention === undefined || typeof value.needsAttention === "boolean") &&
		(value.quietPeriodMs === undefined || (Number.isSafeInteger(value.quietPeriodMs) && value.quietPeriodMs >= 0)) &&
		(value.pendingNotificationCount === undefined || (Number.isSafeInteger(value.pendingNotificationCount) && value.pendingNotificationCount >= 0)) &&
		(value.settings === undefined || isProactiveTaskSettings(value.settings)) &&
		(value.notifications === undefined || (Array.isArray(value.notifications) && value.notifications.every((notification) =>
			notification !== null && typeof notification === "object" && typeof notification.id === "string" &&
			typeof notification.createdAt === "string" && typeof notification.summary === "string" &&
			Array.isArray(notification.occurrenceIds) && notification.occurrenceIds.every((id) => typeof id === "string")))) &&
		Array.isArray(value.sources) && value.sources.every((source) =>
			source !== null && typeof source === "object" &&
			typeof source.title === "string" && typeof source.url === "string" && typeof source.snippet === "string") &&
		(value.conversationId === undefined || typeof value.conversationId === "string");
}

function isProactiveTaskSettings(value) {
	return value !== null && typeof value === "object" && typeof value.request === "string" &&
		(value.kind === "scheduled" || value.kind === "monitoring") &&
		(value.runAt === undefined || typeof value.runAt === "string") &&
		(value.timeZone === undefined || typeof value.timeZone === "string") &&
		(value.quietPeriodMs === undefined || (Number.isSafeInteger(value.quietPeriodMs) && value.quietPeriodMs >= 0)) &&
		(value.fileReferences === undefined || (Array.isArray(value.fileReferences) && value.fileReferences.every((reference) =>
			reference !== null && typeof reference === "object" &&
			(reference.cloudPath === undefined || typeof reference.cloudPath === "string") &&
			(reference.pcPath === undefined || typeof reference.pcPath === "string")))) &&
		(value.cadence === undefined || (value.cadence !== null && typeof value.cadence === "object" &&
			Number.isSafeInteger(value.cadence.interval) && value.cadence.interval > 0 &&
			["hours", "days", "weeks", "months", "years"].includes(value.cadence.unit)));
}

function renderProactiveHistory(content, history, task) {
	content.replaceChildren();
	const messages = document.createElement("div");
	messages.className = "proactive-history-messages";
	messages.dataset.taskId = task.id;
	const occurrenceSummaries = new Set(history.map((occurrence) => occurrence.summary).filter((summary) => summary !== undefined));
	const historyOccurrenceIds = new Set(history.map((occurrence) => occurrence.id));
	content.append(messages);
	if (history.length === 0) {
		const userMessage = createMessage("user", task.request, "", task.createdAt);
		const assistantMessage = createMessage("assistant", task.state === "scheduled"
			? `已安排，将于 ${task.runAt ? localDateTimeLabel(task.runAt) : "计划时间"} 执行。`
			: `当前状态：${proactiveStateLabels[task.state]}。`, "", task.updatedAt);
		messages.append(userMessage.row, assistantMessage.row);
	} else {
		for (const occurrence of history) {
			const userMessage = createMessage("user", task.request, "", occurrence.scheduledAt);
			const assistantMessage = createMessage("assistant", "");
			if (occurrence.summary) {
				const result = document.createElement("div");
				result.className = "message-text assistant-answer";
				result.append(renderMarkdown(occurrence.summary));
				assistantMessage.body.append(result);
			}
			if (occurrence.failure) {
				const failure = document.createElement("div");
				failure.className = "message-text proactive-task-failure";
				failure.textContent = occurrence.failure;
				assistantMessage.body.append(failure);
			}
			for (const source of occurrence.sources) {
				const safeUrl = sourceUrl(source.url);
				const link = document.createElement("a");
				link.textContent = source.title || source.url;
				if (safeUrl) {
					link.href = safeUrl;
					link.target = "_blank";
					link.rel = "noopener noreferrer";
				} else {
					link.className = "source-link-invalid";
				}
				const sourceLine = document.createElement("p");
				sourceLine.className = "proactive-history-source";
				sourceLine.append(link);
				assistantMessage.body.append(sourceLine);
			}
			assistantMessage.footer.prepend(messageTimestamp(occurrence.completedAt || occurrence.startedAt || occurrence.scheduledAt));
			assistantMessage.body.append(assistantMessage.footer);
			messages.append(userMessage.row, assistantMessage.row);
		}
	}
	for (const notification of task.notifications ?? []) {
		const notificationIsInHistory = notification.occurrenceIds.length > 0 && notification.occurrenceIds.every((id) => historyOccurrenceIds.has(id));
		if (!notificationIsInHistory && !occurrenceSummaries.has(notification.summary))
			messages.append(createMessage("assistant", notification.summary, "", notification.createdAt).row);
	}
	if ((task.pendingNotificationCount ?? 0) > 0)
		messages.append(createMessage("assistant", `${task.pendingNotificationCount} 条更新将在静默期结束后合并通知。`, "", task.updatedAt).row);
}

function isProactiveTask(value) {
	return value !== null && typeof value === "object" &&
		typeof value.id === "string" && typeof value.request === "string" &&
		(value.mode === "chat" || value.mode === "research") &&
		(value.kind === undefined || value.kind === "scheduled" || value.kind === "monitoring") &&
		(value.kind === "monitoring" || typeof value.runAt === "string") &&
		["scheduled", "queued", "running", "succeeded", "failed", "paused", "cancelled", "deleted"].includes(value.state) &&
		typeof value.createdAt === "string" && typeof value.updatedAt === "string" &&
		Array.isArray(value.sources) && value.sources.every((source) =>
			source !== null && typeof source === "object" &&
			typeof source.title === "string" && typeof source.url === "string" && typeof source.snippet === "string") &&
		(value.conversationId === undefined || typeof value.conversationId === "string") &&
		(value.summary === undefined || typeof value.summary === "string") &&
		(value.failure === undefined || typeof value.failure === "string") &&
		(value.pausedUntil === undefined || typeof value.pausedUntil === "string") &&
		(value.nextOccurrenceId === undefined || typeof value.nextOccurrenceId === "string") &&
		(value.needsAttention === undefined || typeof value.needsAttention === "boolean") &&
		(value.quietPeriodMs === undefined || (Number.isSafeInteger(value.quietPeriodMs) && value.quietPeriodMs >= 0)) &&
		(value.pendingNotificationCount === undefined || (Number.isSafeInteger(value.pendingNotificationCount) && value.pendingNotificationCount >= 0)) &&
		(value.notifications === undefined || (Array.isArray(value.notifications) && value.notifications.every((notification) =>
			notification !== null && typeof notification === "object" && typeof notification.id === "string" &&
			typeof notification.createdAt === "string" && typeof notification.summary === "string" &&
			Array.isArray(notification.occurrenceIds) && notification.occurrenceIds.every((id) => typeof id === "string")))) &&
		(value.cadence === undefined || (value.cadence !== null && typeof value.cadence === "object" &&
			Number.isSafeInteger(value.cadence.interval) && value.cadence.interval > 0 &&
			["hours", "days", "weeks", "months", "years"].includes(value.cadence.unit))) &&
		(value.timeZone === undefined || typeof value.timeZone === "string");
}

function updateProactiveTask(updated) {
	const index = proactiveTasks.findIndex((task) => task.id === updated.id);
	if (index >= 0 && proactiveTasks[index].updatedAt > updated.updatedAt) return;
	if (index < 0) proactiveTasks.push(updated);
	else proactiveTasks[index] = updated;
	if (pendingProactiveSubmission?.requestId === updated.id) clearPendingProactiveSubmission();
	renderProactiveTasks();
	renderHistory();
}

function replaceProactiveTasks(snapshot) {
	if (!Array.isArray(snapshot) || !snapshot.every(isProactiveTask)) {
		void loadProactiveTasks();
		return;
	}
	const snapshotIds = new Set(snapshot.map((task) => task.id));
	const latestTasks = snapshot.map((task) => {
		const previous = proactiveTasks.find((existing) => existing.id === task.id);
		return previous && previous.updatedAt > task.updatedAt ? previous : task;
	});
	proactiveTasks = [...latestTasks, ...proactiveTasks.filter((task) => !snapshotIds.has(task.id))];
	proactiveLoadMessage.textContent = "";
	renderHistory();
	if (pendingProactiveSubmission && proactiveTasks.some((task) => task.id === pendingProactiveSubmission.requestId))
		clearPendingProactiveSubmission();
	renderProactiveTasks();
}

async function loadProactiveTasks() {
	if (proactiveListRefreshing) return;
	proactiveListRefreshing = true;
	try {
		const body = await readJson(await fetch("/api/proactive-tasks", { headers: { Accept: "application/json" } }));
		if (!Array.isArray(body) || !body.every(isProactiveTask)) throw new Error("服务返回的定时任务格式无效。");
		replaceProactiveTasks(body);
	} catch (error) {
		renderProactiveTasks();
		proactiveLoadMessage.textContent = error instanceof Error ? `无法加载任务：${error.message}` : "无法加载定时任务。";
	} finally {
		proactiveListRefreshing = false;
	}
}

function connectProactiveTaskStream() {
	if (!("EventSource" in window)) {
		scheduleProactiveTaskRefresh();
		return;
	}
	proactiveEventStream?.close();
	proactiveEventStream = new EventSource("/api/proactive-tasks/events");
	proactiveEventStream.addEventListener("snapshot", (event) => {
		try {
			replaceProactiveTasks(JSON.parse(event.data));
		} catch {
			void loadProactiveTasks();
		}
	});
	proactiveEventStream.addEventListener("task", (event) => {
		try {
			const task = JSON.parse(event.data);
			if (isProactiveTask(task)) updateProactiveTask(task);
		} catch {
			void loadProactiveTasks();
		}
	});
	proactiveEventStream.onopen = () => {
		clearInterval(proactivePollTimer);
		proactivePollTimer = undefined;
		void loadProactiveTasks();
	};
	proactiveEventStream.onerror = () => scheduleProactiveTaskRefresh();
}

function scheduleProactiveTaskRefresh() {
	if (!proactivePollTimer) proactivePollTimer = setInterval(() => void loadProactiveTasks(), 5000);
}

function readPendingProactiveSubmission() {
	try {
		const value = JSON.parse(localStorage.getItem(pendingProactiveSubmissionKey) || "null");
		if (value && typeof value.requestId === "string" && typeof value.request === "string" &&
			(value.mode === "chat" || value.mode === "research") &&
			(value.kind === undefined || value.kind === "scheduled" || value.kind === "monitoring") &&
			(value.kind === "monitoring" || typeof value.runAt === "string") &&
			(value.cadence === undefined || (value.cadence !== null && typeof value.cadence === "object" &&
				Number.isSafeInteger(value.cadence.interval) && value.cadence.interval > 0 &&
				["hours", "days", "weeks", "months", "years"].includes(value.cadence.unit))) &&
			(value.timeZone === undefined || typeof value.timeZone === "string")) return value;
	} catch {
		// Ignore malformed local storage and keep the scheduling form available.
	}
	return undefined;
}

function persistPendingProactiveSubmission(submission) {
	try {
		localStorage.setItem(pendingProactiveSubmissionKey, JSON.stringify(submission));
		return true;
	} catch {
		proactiveFormMessage.textContent = "浏览器无法保存待提交任务，请检查本地存储后重试。";
		return false;
	}
}

function clearPendingProactiveSubmission() {
	pendingProactiveSubmission = undefined;
	clearTimeout(pendingProactiveRetryTimer);
	pendingProactiveRetryTimer = undefined;
	pendingProactiveRetryDelay = 1000;
	try {
		localStorage.removeItem(pendingProactiveSubmissionKey);
	} catch {
		// The server deduplicates retries by request id, so a stale local copy is safe.
	}
	setProactiveFormDisabled(false);
}

function setProactiveFormDisabled(disabled) {
	proactiveRequestInput.disabled = disabled;
	const monitoring = proactiveScheduleKind.value === "monitoring";
	proactiveRunAtInput.disabled = disabled || monitoring;
	proactiveRunAtInput.required = !monitoring;
	proactiveScheduleKind.disabled = disabled;
	proactiveCadenceControls.hidden = monitoring || proactiveScheduleKind.value !== "recurring";
	proactiveCadenceInterval.disabled = disabled || monitoring || proactiveScheduleKind.value !== "recurring";
	proactiveCadenceUnit.disabled = disabled || monitoring || proactiveScheduleKind.value !== "recurring";
	proactiveCadenceInterval.required = !monitoring && proactiveScheduleKind.value === "recurring";
	proactiveCadenceHelp.hidden = monitoring || proactiveScheduleKind.value !== "recurring";
	proactiveQuietPeriodInput.disabled = disabled;
	proactiveSubmitButton.disabled = disabled;
}

function scheduleProactiveSubmissionRetry() {
	if (pendingProactiveRetryTimer || pendingProactiveSubmission === undefined) return;
	proactiveFormMessage.textContent = "任务暂存于浏览器，服务恢复后会使用相同编号重试。";
	pendingProactiveRetryTimer = setTimeout(() => {
		pendingProactiveRetryTimer = undefined;
		void sendProactiveSubmission();
	}, pendingProactiveRetryDelay);
	pendingProactiveRetryDelay = Math.min(pendingProactiveRetryDelay * 2, 30_000);
}

async function sendProactiveSubmission() {
	if (pendingProactiveSubmission === undefined || proactiveSubmissionSending) return;
	proactiveSubmissionSending = true;
	setProactiveFormDisabled(true);
	try {
		const submission = pendingProactiveSubmission;
		const response = await fetch("/api/proactive-tasks", {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify(submission),
			signal: AbortSignal.timeout(20_000),
		});
		if (response.status >= 400 && response.status < 500) {
			const body = await response.json().catch(() => ({}));
			clearPendingProactiveSubmission();
			proactiveFormMessage.textContent = typeof body.error === "string" ? body.error : `请求失败 (${response.status})`;
			return;
		}
		if (!response.ok) throw new Error(`服务暂不可用 (${response.status})`);
		const task = await response.json();
		if (!isProactiveTask(task)) throw new Error("服务未返回有效任务，正在使用相同编号重试。");
		clearPendingProactiveSubmission();
		updateProactiveTask(task);
		proactiveForm.reset();
		setProactiveFormDisabled(false);
		navigateProactive("home");
	} catch {
		scheduleProactiveSubmissionRetry();
	} finally {
		proactiveSubmissionSending = false;
		setProactiveFormDisabled(pendingProactiveSubmission !== undefined);
	}
}

function conversations() {
	const grouped = new Map();
	const proactiveConversationIds = new Set(proactiveTasks.map((task) => task.conversationId).filter((id) => id !== undefined));
	const orderedTasks = [...tasks].filter((item) => !proactiveConversationIds.has(item.conversationId)).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
	for (const task of orderedTasks) rememberConversationTurn(task);
	for (const task of orderedTasks.sort((left, right) => conversationTurnOrder(left) - conversationTurnOrder(right))) {
		const id = task.conversationId || task.id;
		const conversation = grouped.get(id) ?? { id, turns: [] };
		conversation.turns.push(task);
		grouped.set(id, conversation);
	}
	return [...grouped.values()].sort((left, right) => right.turns.at(-1).createdAt.localeCompare(left.turns.at(-1).createdAt));
}

function rememberConversationTurn(task, requestId = task.optimisticRequestId ?? (task.id.startsWith("overview-message-") ? task.id.slice("overview-message-".length) : task.id)) {
	const conversationId = task.conversationId || task.id;
	let conversationOrders = conversationTurnOrders.get(conversationId);
	if (!conversationOrders) {
		conversationOrders = { next: 0, byRequestId: new Map() };
		conversationTurnOrders.set(conversationId, conversationOrders);
	}
	let order = conversationOrders.byRequestId.get(requestId);
	if (order === undefined) {
		order = conversationOrders.next++;
		conversationOrders.byRequestId.set(requestId, order);
	}
	conversationOrders.byRequestId.set(task.id, order);
	return order;
}

function conversationTurnOrder(task) {
	const conversationId = task.conversationId || task.id;
	const requestId = task.optimisticRequestId ?? (task.id.startsWith("overview-message-") ? task.id.slice("overview-message-".length) : task.id);
	return conversationTurnOrders.get(conversationId)?.byRequestId.get(requestId) ?? rememberConversationTurn(task);
}

function orderedConversationTasks(conversationTasks) {
	const orderedTasks = [...conversationTasks].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
	for (const task of orderedTasks) rememberConversationTurn(task);
	return orderedTasks.sort((left, right) => conversationTurnOrder(left) - conversationTurnOrder(right));
}

function renderHistory() {
	updatePluginMenuSearchSelection();
	renderWorkerConversationMenu();
	if (!workerContextPanel.hidden) renderWorkerContext();
	taskList.classList.remove("has-open-conversation-menu");
	for (const popup of document.querySelectorAll(".conversation-menu-popup")) popup.remove();
	taskList.replaceChildren();
	const items = conversations();
	const currentConversation = items.find((conversation) => conversation.id === selectedConversationId);
	const currentTitle = currentConversation?.turns[0].conversationTitle || currentConversation?.turns[0].request;
	currentConversationTitle.hidden = currentTitle === undefined;
	currentConversationTitle.textContent = currentTitle ?? "";
	if (currentTitle !== undefined) currentConversationTitle.title = currentTitle;
	else currentConversationTitle.removeAttribute("title");
	if (taskTreeView === "flat") {
		renderFlatTaskTree();
		return;
	}
	if (mainConversationEntries.length || tasks.some((task) => task.workerId || task.parentTaskId || task.conversationId === "coordinator-overview")) {
		renderWorkerTaskTree();
		return;
	}
	if (!items.length) {
		const empty = document.createElement("p");
		empty.className = "history-empty";
		empty.textContent = "对话会显示在这里";
		taskList.append(empty);
		return;
	}
	for (const conversation of items) {
		const first = conversation.turns[0];
		const latest = conversation.turns.at(-1);
		const button = document.createElement("button");
		button.type = "button";
		button.className = `history-item${conversation.id === selectedConversationId ? " is-active" : ""}`;
		button.setAttribute("aria-current", conversation.id === selectedConversationId ? "page" : "false");
		const title = first.conversationTitle || first.request;
		button.textContent = title;
		button.title = title;
		const meta = document.createElement("span");
		meta.className = "history-item-meta";
		meta.textContent = latest.state === "queued" || latest.state === "running" ? "处理中" : dateLabel(latest.updatedAt);
		button.append(meta);
		button.addEventListener("click", () => openConversation(conversation.id));
		const row = document.createElement("div");
		row.className = "history-item-row";
		row.append(button, createConversationMenu(conversation, title));
		taskList.append(row);
	}
}

function renderWorkerConversationMenu() {
	workerMenuPopup.replaceChildren();
	const conversationTasks = tasks.filter((task) => task.conversationId === selectedConversationId && (task.workerId || task.parentTaskId));
	const isWorkerConversation = conversationTasks.length > 0;
	const menuLabel = isWorkerConversation ? "Subagent 任务" : "Worker 对话";
	workerMenuTrigger.setAttribute("aria-label", menuLabel);
	workerMenuTrigger.title = menuLabel;
	workerMenuPopup.setAttribute("aria-label", menuLabel);
	const parentTaskIds = new Set(conversationTasks.map((task) => task.id));
	const subagentTasks = isWorkerConversation ? tasks.filter((task) => task.parentTaskId && parentTaskIds.has(task.parentTaskId)) : [];
	const latestTaskByConversation = new Map();
	const firstTaskByConversation = new Map();
	for (const task of tasks
		.filter((task) => task.workerId && !task.parentTaskId)
		.sort(compareTaskRecency)) {
		if (!latestTaskByConversation.has(task.conversationId)) latestTaskByConversation.set(task.conversationId, task);
	}
	for (const task of tasks
		.filter((task) => task.workerId && !task.parentTaskId)
		.sort((left, right) => left.createdAt.localeCompare(right.createdAt))) {
		if (!firstTaskByConversation.has(task.conversationId)) firstTaskByConversation.set(task.conversationId, task);
	}
	const menuTasks = isWorkerConversation ? subagentTasks : [...latestTaskByConversation.values()];
	if (menuTasks.length === 0) {
		const empty = document.createElement("p");
		empty.className = "worker-menu-empty";
		empty.textContent = isWorkerConversation ? "当前 Worker 暂无 Subagent 任务" : "Worker 对话会显示在这里";
		workerMenuPopup.append(empty);
		return;
	}
	const heading = document.createElement("p");
	heading.className = "worker-menu-heading";
	heading.textContent = `${isWorkerConversation ? "Subagent 任务" : "Worker 对话"} · ${menuTasks.length}`;
	workerMenuPopup.append(heading);
	for (const task of menuTasks) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "worker-menu-item";
		button.dataset.workerContextTaskId = task.id;
		button.setAttribute("aria-current", task.id === selectedWorkerContextTaskId ? "true" : "false");
		const titleTask = isWorkerConversation ? task : firstTaskByConversation.get(task.conversationId) ?? task;
		const title = document.createElement("span");
		title.className = "worker-menu-item-title";
		title.textContent = titleTask.conversationTitle || titleTask.request;
		const state = document.createElement("span");
		state.className = `worker-menu-item-state is-${task.state}`;
		state.textContent = taskStateLabel(task.state);
		button.append(title, state);
		workerMenuPopup.append(button);
	}
}

function compareTaskRecency(left, right) {
	return right.updatedAt.localeCompare(left.updatedAt) || right.createdAt.localeCompare(left.createdAt);
}

function taskStateLabel(state) {
	if (state === "queued") return "排队中";
	if (state === "running") return "运行中";
	if (state === "failed") return "失败";
	if (state === "cancelled") return "已取消";
	return "已完成";
}

function openWorkerContext(taskId) {
	selectedWorkerContextTaskId = taskId;
	workerContextPanel.hidden = false;
	document.querySelector("#chat-view").classList.add("has-worker-context");
	workerMenuPopup.hidden = true;
	workerMenuTrigger.setAttribute("aria-expanded", "false");
	renderWorkerConversationMenu();
	renderWorkerContext();
}

function closeWorkerContext() {
	workerContextPanel.hidden = true;
	document.querySelector("#chat-view").classList.remove("has-worker-context");
	selectedWorkerContextTaskId = undefined;
	workerContextEventStream?.close();
	workerContextEventStream = undefined;
	streamedWorkerContextConversationId = undefined;
}

function renderWorkerContext() {
	const task = tasks.find((item) => item.id === selectedWorkerContextTaskId);
	if (!task) {
		closeWorkerContext();
		return;
	}
	const parent = task.parentTaskId ? tasks.find((item) => item.id === task.parentTaskId) : undefined;
	connectWorkerContextStream(task.conversationId);
	workerContextTitle.textContent = task.conversationTitle || task.request;
	workerContextStatus.textContent = `${parent ? "Subagent" : workerDisplayName(task)} · ${taskStateLabel(task.state)}`;
	workerContextContent.replaceChildren();
	if (parent) {
		const breadcrumb = document.createElement("button");
		breadcrumb.type = "button";
		breadcrumb.className = "worker-context-parent";
		breadcrumb.textContent = `← ${parent.conversationTitle || parent.request}`;
		breadcrumb.addEventListener("click", () => openWorkerContext(parent.id));
		workerContextContent.append(breadcrumb);
	}
	const turns = orderedConversationTasks(tasks.filter((item) => item.conversationId === task.conversationId));
	for (const turn of turns) {
		renderTaskTurn(workerContextContent, turn);
		const children = tasks.filter((item) => item.parentTaskId === turn.id).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
		if (children.length === 0) continue;
		const childSection = document.createElement("section");
		childSection.className = "worker-context-children";
		const heading = document.createElement("h3");
		heading.textContent = `Subagent 对话 · ${children.length}`;
		childSection.append(heading);
		for (const child of children) {
			const childButton = document.createElement("button");
			childButton.type = "button";
			childButton.className = "worker-context-child";
			childButton.dataset.workerContextTaskId = child.id;
			const childTitle = document.createElement("span");
			childTitle.className = "worker-context-child-title";
			childTitle.textContent = child.conversationTitle || child.request;
			const childState = document.createElement("span");
			childState.className = "worker-context-child-state";
			childState.textContent = taskStateLabel(child.state);
			childButton.append(childTitle, childState);
			childSection.append(childButton);
		}
		workerContextContent.append(childSection);
	}
	if (pendingSubmission?.conversationId === task.conversationId && workerRequestInput.value.trim() !== pendingSubmission.request) {
		workerRequestInput.value = pendingSubmission.request;
		updateWorkerComposerState();
	}
}

function setTaskTreeView(view) {
	taskTreeView = view;
	taskTreeWorkers.setAttribute("aria-selected", String(view === "workers"));
	taskTreeFlat.setAttribute("aria-selected", String(view === "flat"));
	renderHistory();
}

function renderWorkerTaskTree() {
	const mainEntries = mainConversationEntries.filter((item) => item.conversationId === "coordinator-overview" || item.conversationId.startsWith("main-conversation-"));
	if (mainEntries.length) {
		const heading = document.createElement("div");
		heading.className = "task-tree-worker-heading";
		heading.textContent = "主对话";
		taskList.append(heading);
		for (const item of mainEntries.sort((a, b) => b.recency.localeCompare(a.recency))) renderConversationTreeItem(item);
	}
	const workers = new Map();
	const assignedTasks = [...tasks]
		.filter((task) => task.conversationId !== "coordinator-overview" && task.workerId)
		.sort((left, right) => Number(right.state === "queued" || right.state === "running") - Number(left.state === "queued" || left.state === "running") || right.updatedAt.localeCompare(left.updatedAt));
	for (const task of assignedTasks) {
		const workerKey = task.workerName ? `name:${task.workerName}` : `worker:${task.workerId}`;
		const workerTasks = workers.get(workerKey) ?? [];
		workerTasks.push(task);
		workers.set(workerKey, workerTasks);
	}
	if (workers.size === 0 && mainEntries.length === 0) return renderEmptyTaskTree();
	for (const workerTasks of workers.values()) {
		const representative = workerTasks.find((task) => !task.parentTaskId) ?? workerTasks[0];
		const firstTask = [...workerTasks].filter((task) => !task.parentTaskId).sort((left, right) => left.createdAt.localeCompare(right.createdAt))[0] ?? representative;
		const heading = document.createElement("div");
		heading.className = "task-tree-worker-heading";
		heading.textContent = representative ? workerDisplayName(representative) : "任务执行";
		taskList.append(heading);
		const entries = allConversationEntries.filter((item) => workerTasks.some((task) => task.conversationId === item.conversationId));
		if (entries.length) for (const item of entries) renderConversationTreeItem(item);
		else if (representative && firstTask) renderTaskTreeItem(representative, taskSummaryTitle(firstTask), workerTasks.some((task) => task.state === "queued" || task.state === "running"));
	}
}

function renderConversationTreeItem(item, nested = true, isRunning = false) {
	const button = document.createElement("button");
	button.type = "button";
	button.className = `history-item task-tree-item${nested ? " history-child-item" : ""}${item.conversationId === selectedConversationId ? " is-active" : ""}`;
	button.setAttribute("aria-current", item.conversationId === selectedConversationId ? "page" : "false");
	const content = document.createElement("span");
	content.className = "task-tree-item-content";
	if (isRunning) {
		const spinner = document.createElement("span");
		spinner.className = "task-tree-spinner";
		spinner.setAttribute("aria-hidden", "true");
		content.append(spinner);
	}
	const label = document.createElement("span");
	label.className = "task-tree-item-title";
	label.textContent = item.title;
	content.append(label);
	button.append(content);
	button.title = item.title;
	button.addEventListener("click", () => openConversation(item.conversationId));
	const row = document.createElement("div");
	row.className = "history-item-row";
	row.append(button, createConversationMenu({ id: item.conversationId }, item.title));
	taskList.append(row);
}

function renderFlatTaskTree() {
	const entries = [...new Map(allConversationEntries.map((item) => [item.conversationId, item])).values()].sort((left, right) => right.recency.localeCompare(left.recency));
	if (entries.length === 0) return renderEmptyTaskTree();
	for (const item of entries) {
		const active = tasks.some((task) => task.conversationId === item.conversationId && (task.state === "queued" || task.state === "running"));
		renderConversationTreeItem(item, false, active);
	}
}

function renderEmptyTaskTree() {
	const empty = document.createElement("p");
	empty.className = "history-empty";
	empty.textContent = "对话会显示在这里";
	taskList.append(empty);
}

function taskSummaryTitle(task) {
	const title = task.conversationTitle || task.summary?.split(/[\r\n。！？.!?]/u, 1)[0]?.trim() || "新任务";
	return Array.from(title).slice(0, 80).join("");
}

function workerDisplayName(task) {
	const assignedName = task.workerName?.trim();
	if (assignedName) return Array.from(assignedName).slice(0, 40).join("");
	const taskTitle = task.conversationTitle || task.request.split(/[\r\n。！？.!?]/u, 1)[0]?.trim() || "任务执行";
	return Array.from(taskTitle).slice(0, 40).join("");
}

function renderTaskTreeItem(task, title, isRunning = task.state === "queued" || task.state === "running") {
	const button = document.createElement("button");
	button.type = "button";
	button.className = `history-item task-tree-item${task.conversationId === selectedConversationId ? " is-active" : ""}`;
	button.setAttribute("aria-current", task.conversationId === selectedConversationId ? "page" : "false");
	button.setAttribute("aria-label", `${title}${isRunning ? " · 正在处理" : ""}`);
	button.title = title;
	const content = document.createElement("span");
	content.className = "task-tree-item-content";
	if (isRunning) {
		const spinner = document.createElement("span");
		spinner.className = "task-tree-spinner";
		spinner.setAttribute("aria-hidden", "true");
		content.append(spinner);
	}
	const label = document.createElement("span");
	label.className = "task-tree-item-title";
	label.textContent = title;
	content.append(label);
	button.append(content);
	button.addEventListener("click", () => {
		if (task.workerId || task.parentTaskId) openWorkerContext(task.id);
		else openConversation(task.conversationId);
	});
	const row = document.createElement("div");
	row.className = "history-item-row";
	row.append(button, createConversationMenu({ id: task.conversationId }, taskSummaryTitle(task)));
	taskList.append(row);
}

function createConversationMenu(conversation, title) {
	const menu = document.createElement("div");
	menu.className = "proactive-task-menu history-item-menu";
	const trigger = document.createElement("button");
	trigger.type = "button";
	trigger.className = "proactive-task-menu-trigger";
	trigger.setAttribute("aria-label", `${title} 的更多操作`);
	trigger.setAttribute("aria-haspopup", "menu");
	trigger.setAttribute("aria-expanded", "false");
	trigger.title = "更多操作";
	trigger.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="10" r="1"/><circle cx="10" cy="10" r="1"/><circle cx="16" cy="10" r="1"/></svg>';
	const popup = document.createElement("div");
	popup.className = "proactive-task-menu-popup conversation-menu-popup";
	popup.setAttribute("role", "menu");
	popup.hidden = true;
	trigger.setAttribute("aria-controls", `conversation-menu-${conversation.id}`);
	popup.id = `conversation-menu-${conversation.id}`;
	document.body.append(popup);
	trigger.addEventListener("click", (event) => {
		event.stopPropagation();
		if (popup.hidden) {
			for (const openTrigger of document.querySelectorAll(".history-item-menu .proactive-task-menu-trigger[aria-expanded='true']")) {
				if (openTrigger !== trigger) closeProactiveMenu(openTrigger);
			}
		}
		popup.hidden = !popup.hidden;
		trigger.setAttribute("aria-expanded", String(!popup.hidden));
		menu.closest(".history-item-row").querySelector(".history-item").classList.toggle("is-menu-open", !popup.hidden);
		taskList.classList.toggle("has-open-conversation-menu", !popup.hidden);
		if (!popup.hidden) positionConversationMenuPopup(trigger, popup);
	});
	const rename = document.createElement("button");
	rename.type = "button";
	rename.className = "proactive-task-menu-item conversation-menu-item";
	rename.setAttribute("role", "menuitem");
	rename.innerHTML = '<img src="/edit.svg" alt="" aria-hidden="true"><span>重命名</span>';
	rename.addEventListener("click", () => openRenameConversation(conversation, title));
	const remove = document.createElement("button");
	remove.type = "button";
	remove.className = "proactive-task-menu-item conversation-menu-item";
	remove.setAttribute("role", "menuitem");
	remove.innerHTML = '<img src="/delete.svg" alt="" aria-hidden="true"><span>永久删除</span>';
	remove.addEventListener("click", () => void deleteConversation(conversation.id, remove));
	popup.append(rename, remove);
	menu.append(trigger);
	return menu;
}

function openRenameConversation(conversation, title) {
	renameConversationInput.value = title;
	renameConversationError.textContent = "";
	renameConversationDialog.dataset.conversationId = conversation.id;
	renameConversationDialog.showModal();
	renameConversationInput.focus();
	renameConversationInput.select();
}

async function saveConversationTitle() {
	if (!renameConversationForm.reportValidity()) return;
	const conversationId = renameConversationDialog.dataset.conversationId;
	const title = renameConversationInput.value.trim();
	saveConversationTitleButton.disabled = true;
	renameConversationError.textContent = "";
	try {
		const result = await readJson(await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/title`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ title }),
		}));
		if (typeof result.title !== "string") throw new Error("服务未返回已保存的标题。");
		for (const task of tasks)
			if ((task.conversationId || task.id) === conversationId) task.conversationTitle = result.title;
		renderHistory();
		renameConversationDialog.close();
	} catch (error) {
		renameConversationError.textContent = error instanceof Error ? error.message : "无法保存标题。";
	} finally {
		saveConversationTitleButton.disabled = false;
	}
}

function positionConversationMenuPopup(trigger, popup) {
	const triggerBounds = trigger.getBoundingClientRect();
	const popupBounds = popup.getBoundingClientRect();
	const left = triggerBounds.right + 6 + popupBounds.width <= window.innerWidth
		? triggerBounds.right + 6
		: triggerBounds.left - popupBounds.width - 6;
	const top = Math.min(triggerBounds.top, window.innerHeight - popupBounds.height - 8);
	popup.style.left = `${Math.max(8, left)}px`;
	popup.style.top = `${Math.max(8, top)}px`;
}

async function deleteConversation(conversationId, button) {
	const selectedConversationWasPersisted = selectedConversationId !== null && (tasks.some((task) => task.conversationId === selectedConversationId) || allConversationEntries.some((item) => item.conversationId === selectedConversationId));
	button.disabled = true;
	try {
		await readJson(await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, { method: "DELETE" }));
		tasks = tasks.filter((task) => (task.conversationId || task.id) !== conversationId);
		allConversationEntries = allConversationEntries.filter((item) => item.conversationId !== conversationId);
		mainConversationEntries = mainConversationEntries.filter((item) => item.conversationId !== conversationId);
		pendingApprovals = pendingApprovals.filter((approval) => approval.conversationId !== conversationId);
		if (selectedConversationId === conversationId) {
			closeWorkerContext();
			eventStream?.close();
			eventStream = undefined;
			streamedConversationId = undefined;
			clearInterval(pollTimer);
			selectedConversationId = null;
			conversationNavigationVersion++;
			updateUrlState("replace");
			renderConversation();
		}
		renderHistory();
		while (listRefreshing) await new Promise((resolve) => setTimeout(resolve, 10));
		await loadTasks();
		if (selectedConversationWasPersisted && selectedConversationId && !tasks.some((task) => task.conversationId === selectedConversationId) && !allConversationEntries.some((item) => item.conversationId === selectedConversationId)) {
			closeWorkerContext();
			eventStream?.close();
			eventStream = undefined;
			streamedConversationId = undefined;
			clearInterval(pollTimer);
			selectedConversationId = null;
			conversationNavigationVersion++;
			updateUrlState("replace");
			renderConversation();
			updateCharacterCount();
		}
	} catch (error) {
		button.disabled = false;
		formMessage.textContent = error instanceof Error ? error.message : "无法删除此对话。";
	}
}

function createMessage(role, content, className = "", timestamp) {
	const row = document.createElement("article");
	row.className = `message-row message-${role}${className ? ` ${className}` : ""}`;
	if (role === "assistant") {
		const avatar = document.createElement("span");
		avatar.className = "assistant-avatar";
		avatar.setAttribute("aria-hidden", "true");
		avatar.innerHTML = '<img src="/pi-logo.jpg" alt="">';
		row.append(avatar);
	}
	const body = document.createElement("div");
	body.className = "message-body";
	const text = document.createElement("div");
	text.className = "message-text";
	if (role === "assistant") {
		text.classList.add("assistant-answer");
		text.append(renderMarkdown(content));
	} else text.textContent = content;
	body.append(text);
	const footer = document.createElement("div");
	footer.className = "message-footer";
	if (timestamp) footer.append(messageTimestamp(timestamp));
	const copy = document.createElement("button");
	copy.type = "button";
	copy.className = "message-copy-button";
	copy.setAttribute("aria-label", "复制消息");
	copy.title = "复制消息";
	copy.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="6" width="9" height="11" rx="1.5"/><path d="M13 6V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v9A1.5 1.5 0 0 0 4.5 15H7"/></svg>';
	copy.addEventListener("click", async () => {
		const copied = body.cloneNode(true);
		copied.querySelectorAll(".message-footer, .message-copy-button").forEach((element) => element.remove());
		try {
			await navigator.clipboard.writeText(copied.innerText.trim());
			copy.setAttribute("aria-label", "已复制");
			copy.title = "已复制";
			window.setTimeout(() => {
				copy.setAttribute("aria-label", "复制消息");
				copy.title = "复制消息";
			}, 1500);
		} catch {
			copy.setAttribute("aria-label", "复制失败");
			copy.title = "复制失败";
		}
	});
	footer.append(copy);
	body.append(footer);
	row.append(body);
	return { row, body, footer };
}

function renderConversation() {
	const scrollRevision = conversationScrollRevision;
	const shouldScrollToBottom = lastRenderedConversationId !== selectedConversationId || conversationScroll.scrollHeight - conversationScroll.scrollTop - conversationScroll.clientHeight <= 48;
	lastRenderedConversationId = selectedConversationId;
	conversationContent.replaceChildren();
	conversationTurnRail.hidden = true;
	conversationTurnTicks.replaceChildren();
	conversationTurnPreview.hidden = true;
	const conversation = conversations().find((item) => item.id === selectedConversationId);
	if (!conversation) {
		if (coordinatorOverviewLoadingConversationId === selectedConversationId) {
			const loading = document.createElement("div");
			loading.className = "conversation-loading";
			loading.setAttribute("role", "status");
			loading.setAttribute("aria-busy", "true");
			const spinner = document.createElement("span");
			spinner.className = "conversation-loading-spinner";
			spinner.setAttribute("aria-hidden", "true");
			loading.append(spinner, document.createTextNode("正在打开主对话…"));
			conversationContent.append(loading);
			return;
		}
		if (selectedConversationId?.startsWith("main-conversation-") && coordinatorOverview?.messages.length === 0) {
			conversationContent.append(createWelcome());
			return;
		}
		if ((selectedConversationId === "coordinator-overview" || selectedConversationId?.startsWith("main-conversation-")) && coordinatorOverview) {
			if (selectedConversationId === "coordinator-overview" && coordinatorOverview.onboarding) renderCoordinatorGreeting(coordinatorOverview.onboarding);
			else if (coordinatorOverview.messages.length === 0) renderFirstRunOnboarding();
			else conversationContent.append(createWelcome());
			return;
		}
		conversationContent.append(createWelcome());
		return;
	}
	if (selectedConversationId === "coordinator-overview") {
		if (coordinatorOverview?.onboarding) renderCoordinatorGreeting(coordinatorOverview.onboarding);
	}
	for (const task of conversation.turns) renderTaskTurn(conversationContent, task);
	renderConversationTurnRail(conversation.turns);
	for (const approval of pendingApprovals.filter((item) => item.conversationId === selectedConversationId))
		renderApproval(approval);
	const clarification = pendingClarifications.find((item) => item.conversationId === selectedConversationId);
	if (clarification) renderClarification(clarification);
	requestAnimationFrame(() => {
		if (shouldScrollToBottom && scrollRevision === conversationScrollRevision) conversationScroll.scrollTop = conversationScroll.scrollHeight;
	});
}

function renderConversationTurnRail(turns) {
	const navigableTurns = turns.filter((task) => !task.id.startsWith("overview-task-"));
	if (navigableTurns.length === 0) return;
	conversationTurnRail.hidden = false;
	for (const task of navigableTurns) {
		const tick = document.createElement("button");
		tick.type = "button";
		tick.className = "conversation-turn-tick";
		tick.setAttribute("aria-label", `跳转到对话：${task.request}`);
		tick.dataset.targetId = `conversation-turn-${task.id}`;
		tick.dataset.request = task.request;
		tick.dataset.reply = task.summary || "Cooky 尚未返回内容。";
		tick.addEventListener("pointerenter", () => showConversationTurnPreview(tick));
		tick.addEventListener("focus", () => showConversationTurnPreview(tick));
		tick.addEventListener("pointerleave", () => { if (document.activeElement !== tick) conversationTurnPreview.hidden = true; });
		tick.addEventListener("blur", () => { conversationTurnPreview.hidden = true; });
		tick.addEventListener("click", () => {
			const target = document.getElementById(tick.dataset.targetId);
			if (!target) return;
			const scrollTop = target.getBoundingClientRect().top - conversationScroll.getBoundingClientRect().top + conversationScroll.scrollTop - 28;
			conversationScroll.scrollTo({ top: scrollTop, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
		});
		conversationTurnTicks.append(tick);
	}
}

function showConversationTurnPreview(tick) {
	conversationTurnPreviewUser.textContent = tick.dataset.request;
	conversationTurnPreviewReply.textContent = `Cooky：${tick.dataset.reply}`;
	conversationTurnPreview.hidden = false;
	const tickRect = tick.getBoundingClientRect();
	const railRect = conversationTurnRail.getBoundingClientRect();
	const previewHeight = conversationTurnPreview.offsetHeight;
	const top = Math.max(10, Math.min(railRect.height - previewHeight - 10, tickRect.top - railRect.top + tickRect.height / 2 - previewHeight / 2));
	conversationTurnPreview.style.top = `${top}px`;
}

function renderTaskTurn(container, task) {
	if (!task.id.startsWith("overview-task-")) {
		const userMessage = createMessage("user", task.request, "", task.createdAt);
		userMessage.row.id = `conversation-turn-${task.id}`;
		container.append(userMessage.row);
	}
	if (task.responseDiscarded === true) return;
	const assistantMessage = createMessage("assistant", "");
	if (task.completionNotice) {
		const notice = document.createElement("section");
		notice.className = "coordinator-completion-notice";
		notice.setAttribute("role", "status");
		const icon = document.createElement("span");
		icon.className = "coordinator-completion-icon";
		icon.setAttribute("aria-hidden", "true");
		icon.textContent = task.completionNotice.state === "succeeded" ? "✓" : task.completionNotice.state === "cancelled" ? "×" : "!";
		const title = document.createElement("strong");
		title.className = "coordinator-completion-title";
		title.textContent = task.completionNotice.state === "succeeded"
			? `“${task.completionNotice.workerName}”已完成。`
			: task.completionNotice.state === "cancelled"
			? `“${task.completionNotice.workerName}”已取消。`
			: `“${task.completionNotice.workerName}”未能完成。`;
		notice.append(icon, title);
		if (task.completionNotice.taskId) {
			const taskDetail = document.createElement("button");
			taskDetail.type = "button";
			taskDetail.className = "open-coordinated-task";
			taskDetail.textContent = "打开任务上下文";
			taskDetail.addEventListener("click", () => openWorkerContext(task.completionNotice.taskId));
			notice.append(taskDetail);
		}
		assistantMessage.body.append(notice);
	}
	if (task.state === "queued" || task.state === "running") {
		const capabilityUsage = renderCapabilityUsage(task);
		if (task.summary || capabilityUsage) {
			renderProgressSteps(assistantMessage.body, task);
			const answer = document.createElement("div");
			answer.className = "message-text assistant-answer is-streaming";
			answer.setAttribute("aria-live", "polite");
			if (capabilityUsage) answer.append(capabilityUsage);
			if (task.summary) answer.append(renderMarkdown(task.summary));
			assistantMessage.body.append(answer);
		} else renderProgressSteps(assistantMessage.body, task);
		if (!task.id.startsWith("overview-message-")) {
			const cancel = document.createElement("button");
			cancel.type = "button";
			cancel.className = "cancel-task-button";
			cancel.textContent = "停止任务";
			cancel.addEventListener("click", () => void cancelConversation(task.conversationId, cancel));
			assistantMessage.body.append(cancel);
		}
	} else if (task.state === "cancelled") {
		const notice = document.createElement("section");
		notice.className = "coordinator-completion-notice";
		notice.setAttribute("role", "status");
		const icon = document.createElement("span");
		icon.className = "coordinator-completion-icon";
		icon.setAttribute("aria-hidden", "true");
		icon.textContent = "×";
		const title = document.createElement("strong");
		title.className = "coordinator-completion-title";
		title.textContent = `“${task.workerName || task.conversationTitle || "任务"}”已取消。`;
		notice.append(icon, title);
		assistantMessage.body.append(notice);
		const answer = document.createElement("div");
		answer.className = "message-text assistant-answer";
		answer.textContent = "任务已由你手动终止。还有什么需要我继续做的吗？";
		assistantMessage.body.append(answer);
	} else if (task.state === "failed") {
		renderProgressSteps(assistantMessage.body, task);
		const error = document.createElement("div");
		error.className = "message-error";
		error.setAttribute("role", "alert");
		const errorTitle = document.createElement("strong");
		errorTitle.textContent = "这条消息没有完成";
		const errorText = document.createElement("p");
		errorText.textContent = task.failure || "服务暂时不可用，请检查设置后重试。";
		error.append(errorTitle, errorText);
		assistantMessage.body.append(error);
	} else {
		renderProgressSteps(assistantMessage.body, task);
		const answer = document.createElement("div");
		answer.className = "message-text assistant-answer";
		const capabilityUsage = renderCapabilityUsage(task);
		if (capabilityUsage) answer.append(capabilityUsage);
		answer.append(renderMarkdown(task.summary || "Cooky 没有返回内容。"));
		assistantMessage.body.append(answer);
		if (task.coordinatedTaskId && !task.completionNotice) {
			const taskDetail = document.createElement("button");
			taskDetail.type = "button";
			taskDetail.className = "open-coordinated-task";
			taskDetail.textContent = "打开任务上下文";
			taskDetail.addEventListener("click", () => openWorkerContext(task.coordinatedTaskId));
			assistantMessage.body.append(taskDetail);
		}
		renderSources(assistantMessage.body, task.sources, task.id);
	}
	if ((!task.id.startsWith("overview-") || task.id.startsWith("overview-message-")) && (task.state === "succeeded" || task.state === "failed")) {
		const branch = document.createElement("button");
		branch.type = "button";
		branch.className = "message-branch-button";
		branch.setAttribute("aria-label", "从此处分支");
		branch.title = "从此处分支";
		const icon = document.createElement("img");
		icon.src = "/branch.svg";
		icon.alt = "";
		icon.setAttribute("aria-hidden", "true");
		branch.append(icon);
		branch.addEventListener("click", () => void branchConversation(task, branch));
		assistantMessage.footer.append(branch);
	}
	assistantMessage.footer.prepend(messageTimestamp(task.updatedAt));
	assistantMessage.body.append(assistantMessage.footer);
	container.append(assistantMessage.row);
}

async function branchConversation(task, button) {
	button.disabled = true;
	button.setAttribute("aria-label", "正在创建分支");
	button.title = "正在创建分支";
	try {
		const result = await readJson(await fetch(`/api/conversations/${encodeURIComponent(task.conversationId)}/branches`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ requestId: task.id.startsWith("overview-message-") ? task.id.slice("overview-message-".length) : task.id }),
		}));
		if (typeof result.conversationId !== "string") throw new Error("服务未返回新会话。");
		if (Array.isArray(result.tasks)) {
			const branchTasks = result.tasks.filter(isResearchTask);
			tasks = tasks.filter((item) => item.conversationId !== result.conversationId);
			tasks.push(...branchTasks);
			allConversationEntries.push({ conversationId: result.conversationId, title: result.title || "Worker 对话分支", recency: branchTasks.at(-1)?.updatedAt || new Date().toISOString() });
			selectedWorkerContextTaskId = branchTasks.at(-1)?.id;
			renderHistory();
			renderWorkerContext();
		} else {
			await loadTasks();
			openConversation(result.conversationId);
		}
	} catch (error) {
		button.disabled = false;
		button.setAttribute("aria-label", "从此处分支");
		button.title = "从此处分支";
		formMessage.textContent = error instanceof Error ? error.message : "无法创建会话分支。";
	}
}

function renderCoordinatorGreeting(onboarding) {
	const message = createMessage("assistant", onboarding.greeting, "coordinator-greeting", onboarding.createdAt);
	conversationContent.append(message.row);
}

function renderFirstRunOnboarding() {
	const welcome = document.createElement("section");
	welcome.className = "first-run-onboarding";
	welcome.setAttribute("aria-labelledby", "first-run-title");
	const symbol = document.createElement("div");
	symbol.className = "welcome-symbol";
	symbol.setAttribute("aria-hidden", "true");
	const logo = document.createElement("img");
	logo.src = "/pi-logo.jpg";
	logo.alt = "";
	symbol.append(logo);
	const title = document.createElement("h1");
	title.id = "first-run-title";
	title.textContent = "初次见面，先认识一下";
	const intro = document.createElement("p");
	intro.textContent = "我该怎么称呼自己、怎么称呼你？也可以告诉我你喜欢的交流语言。";
	const card = document.createElement("div");
	card.className = "onboarding-card";
	const tabs = document.createElement("div");
	tabs.className = "onboarding-tabs";
	tabs.setAttribute("role", "tablist");
	tabs.setAttribute("aria-label", "初次设置");
	for (const [index, label] of ["我的名字", "怎么称呼你", "语言偏好"].entries()) {
		const tab = document.createElement("button");
		tab.type = "button";
		tab.className = "onboarding-tab";
		tab.setAttribute("role", "tab");
		tab.setAttribute("aria-selected", String(onboardingStep === index));
		tab.textContent = label;
		tab.addEventListener("click", () => { onboardingStep = index; renderConversation(); });
		tabs.append(tab);
	}
	const prompt = document.createElement("p");
	prompt.className = "onboarding-prompt";
	const options = document.createElement("div");
	options.className = "onboarding-options";
	let customValue = "";
	let customLabel = "其他";
	if (onboardingStep === 0) {
		prompt.textContent = "你希望我叫什么？随时可以改，也可以先保留 Cooky。";
		customValue = onboardingDraft.agentNameOther;
		for (const name of ["Cooky", "小塔", "Aria"]) options.append(createOnboardingChoice(name, onboardingDraft.agentName === name, () => { onboardingDraft.agentName = name; onboardingDraft.agentNameOther = ""; renderConversation(); }));
	} else if (onboardingStep === 1) {
		prompt.textContent = "我该怎么称呼你？这个名字会用于之后的对话。";
		customValue = onboardingDraft.userNameOther;
		customLabel = "填写名字";
		options.append(createOnboardingChoice("暂时跳过", onboardingDraft.userName === "", () => { onboardingDraft.userName = ""; onboardingDraft.userNameOther = ""; renderConversation(); }));
	} else {
		prompt.textContent = "交流语言和风格偏好吗？可以多选，也可以跳过。";
		for (const language of ["中文为主", "中英混用，术语保留英文", "简洁直接，少客套"]) {
			const choice = createOnboardingChoice(language, onboardingDraft.languages.includes(language), () => {
				onboardingDraft.languages = onboardingDraft.languages.includes(language) ? onboardingDraft.languages.filter((item) => item !== language) : [...onboardingDraft.languages, language];
				renderConversation();
			});
			choice.classList.add("is-multiple");
			options.append(choice);
		}
		customValue = onboardingDraft.otherLanguage;
		customLabel = "其他偏好";
	}
	if (onboardingStep < 2) {
		const otherChoice = createOnboardingChoice(customLabel, Boolean(customValue) || (onboardingStep === 0 && onboardingDraft.agentName === "") || (onboardingStep === 1 && onboardingDraft.userName === "custom"), () => {
			if (onboardingStep === 0) onboardingDraft.agentName = "";
			else onboardingDraft.userName = "custom";
			renderConversation();
		});
		options.append(otherChoice);
	}
	const custom = document.createElement("input");
	custom.className = "onboarding-custom-input";
	custom.type = "text";
	custom.maxLength = 80;
	custom.placeholder = onboardingStep === 2 ? "输入其他语言或交流偏好" : "输入名字";
	custom.value = customValue;
	custom.hidden = onboardingStep === 0 ? onboardingDraft.agentName !== "" : onboardingStep === 1 ? onboardingDraft.userName !== "custom" : false;
	custom.addEventListener("input", () => {
		if (onboardingStep === 0) { onboardingDraft.agentNameOther = custom.value; onboardingDraft.agentName = ""; }
		else if (onboardingStep === 1) { onboardingDraft.userNameOther = custom.value; onboardingDraft.userName = "custom"; }
		else onboardingDraft.otherLanguage = custom.value;
	});
	const cardError = document.createElement("p");
	cardError.className = "onboarding-error";
	cardError.setAttribute("role", "alert");
	const actions = document.createElement("div");
	actions.className = "onboarding-actions";
	const previous = document.createElement("button");
	previous.type = "button";
	previous.className = "onboarding-secondary";
	previous.textContent = "上一步";
	previous.disabled = onboardingStep === 0;
	previous.addEventListener("click", () => { onboardingStep--; renderConversation(); });
	const next = document.createElement("button");
	next.type = "button";
	next.className = "onboarding-primary";
	next.textContent = onboardingStep === 2 ? "完成设置" : "下一步";
	next.addEventListener("click", async () => {
		if (onboardingStep === 0 && onboardingDraft.agentName === "" && !onboardingDraft.agentNameOther.trim()) { cardError.textContent = "请输入我希望使用的名字。"; return; }
		if (onboardingStep === 1 && onboardingDraft.userName === "custom" && !onboardingDraft.userNameOther.trim()) { cardError.textContent = "请输入名字，或选择暂时跳过。"; return; }
		if (onboardingStep < 2) { onboardingStep++; renderConversation(); return; }
		const agentName = onboardingDraft.agentNameOther.trim() || onboardingDraft.agentName || "Cooky";
		const userName = onboardingDraft.userName === "custom" ? onboardingDraft.userNameOther.trim() : onboardingDraft.userName;
		const languages = [...onboardingDraft.languages, ...(onboardingDraft.otherLanguage.trim() ? [onboardingDraft.otherLanguage.trim()] : [])];
		next.disabled = true;
		try {
			coordinatorOverview = { ...coordinatorOverview, onboarding: await readJson(await fetch("/api/coordinator/onboarding", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ agentName, userName, languages }) })) };
			renderConversation();
		} catch (error) {
			next.disabled = false;
			cardError.textContent = error instanceof Error ? error.message : "设置未能保存，请重试。";
		}
	});
	actions.append(previous, next);
	card.append(tabs, prompt, options, custom, cardError, actions);
	welcome.append(symbol, title, intro, card);
	conversationContent.append(welcome);
}

function createOnboardingChoice(label, selected, onSelect) {
	const choice = document.createElement("button");
	choice.type = "button";
	choice.className = `onboarding-choice${selected ? " is-selected" : ""}`;
	choice.setAttribute("aria-pressed", String(selected));
	const indicator = document.createElement("span");
	indicator.className = "onboarding-choice-indicator";
	indicator.setAttribute("aria-hidden", "true");
	const text = document.createElement("span");
	text.textContent = label;
	choice.append(indicator, text);
	choice.addEventListener("click", onSelect);
	return choice;
}

function renderCapabilityUsage(task) {
	const usesByPackage = new Map();
	for (const step of task.steps ?? []) {
		const use = step.capabilityUse;
		if (!use) continue;
		const operations = usesByPackage.get(use.packageName) ?? new Set();
		operations.add(`${use.capabilityName} · ${use.operationName}`);
		usesByPackage.set(use.packageName, operations);
	}
	if (usesByPackage.size === 0) return undefined;
	const status = document.createElement("div");
	status.className = "capability-use-status";
	status.setAttribute("aria-label", "本次回答使用的能力包");
	const label = document.createElement("span");
	label.className = "capability-use-label";
	label.textContent = "本次回答使用了";
	status.append(label);
	for (const [packageName, operations] of usesByPackage) {
		const item = document.createElement("span");
		item.className = "capability-use-item";
		const packageBadge = document.createElement("span");
		packageBadge.className = "capability-use-package";
		packageBadge.textContent = packageName;
		const details = document.createElement("span");
		details.className = "capability-use-details";
		details.textContent = [...operations].join("、");
		item.append(packageBadge, details);
		status.append(item);
	}
	return status;
}

function renderProgressSteps(parent, task) {
	const steps = task.steps ?? [];
	if (steps.length === 0 && task.state !== "queued" && task.state !== "running") return;
	const container = document.createElement("div");
	container.className = "assistant-progress-container";
	const progress = document.createElement("details");
	progress.className = "assistant-progress";
	progress.open = expandedProgressTaskIds.has(task.id);
	progress.addEventListener("toggle", () => {
		if (progress.open) expandedProgressTaskIds.add(task.id);
		else expandedProgressTaskIds.delete(task.id);
	});
	const summary = document.createElement("summary");
	summary.className = "assistant-progress-summary";
	const activeStep = [...steps].reverse().find((step) => step.state === "running" || step.state === "waiting_approval" || step.state === "waiting_clarification" || step.state === "waiting_pc");
	const currentStep = activeStep ?? steps.at(-1);
	const title = document.createElement("span");
	title.className = "assistant-progress-title";
	const terminalBlockedStep = (task.state === "succeeded" || task.state === "failed") && steps.at(-1)?.state === "blocked"
		? steps.at(-1)
		: undefined;
	title.textContent = terminalBlockedStep?.summary ?? (task.state === "queued"
		? "等待开始"
		: task.state === "succeeded"
			? `已完成 · ${steps.length} 个步骤`
			: task.state === "failed"
				? `任务未完成 · ${steps.length} 个步骤`
				: currentStep?.summary ?? "Cooky 正在思考…");
	if (currentStep?.state === "running" && task.state === "running") {
		const spinner = document.createElement("span");
		spinner.className = "spinner";
		spinner.setAttribute("aria-hidden", "true");
		summary.append(spinner);
	}
	summary.append(title);
	summary.setAttribute("aria-label", `${title.textContent}；展开执行步骤`);
	progress.append(summary);
	const liveStatus = document.createElement("span");
	liveStatus.className = "assistant-progress-live";
	liveStatus.setAttribute("role", "status");
	liveStatus.setAttribute("aria-live", "polite");
	liveStatus.setAttribute("aria-atomic", "true");
	liveStatus.textContent = currentStep?.summary ?? title.textContent;
	container.append(liveStatus);
	if (steps.length > 0) {
		const list = document.createElement("ol");
		list.className = "assistant-progress-steps";
		for (const step of steps) {
			const item = document.createElement("li");
			item.className = "assistant-progress-step";
			const text = document.createElement("span");
			text.className = "assistant-progress-step-summary";
			text.textContent = step.summary;
			const state = document.createElement("span");
			state.className = `assistant-progress-step-state progress-state-${step.state}`;
			state.textContent = progressStepStateLabel(step.state);
			item.append(text, state);
			list.append(item);
		}
		progress.append(list);
	}
	container.append(progress);
	parent.append(container);
}

function progressStepStateLabel(state) {
	if (state === "running") return "进行中";
	if (state === "waiting_approval") return "等待确认";
	if (state === "waiting_clarification") return "等待补充信息";
	if (state === "waiting_pc") return "等待 PC";
	if (state === "blocked") return "已阻止";
	return state === "completed" ? "已完成" : "未完成";
}

async function cancelConversation(conversationId, button) {
	button.disabled = true;
	button.textContent = "正在停止…";
	button.setAttribute("aria-busy", "true");
	try {
		await readJson(await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/cancel`, { method: "POST" }));
		button.textContent = "停止请求已处理";
		button.removeAttribute("aria-busy");
		await loadTasks();
	} catch (error) {
		button.disabled = false;
		button.textContent = "停止任务";
		button.removeAttribute("aria-busy");
		formMessage.textContent = error instanceof Error ? error.message : "无法停止任务。";
	}
}

function renderApproval(approval) {
	const message = createMessage("assistant", "");
	const card = document.createElement("section");
	card.className = "command-approval";
	card.setAttribute("aria-label", "PowerShell 命令审批");
	const title = document.createElement("strong");
	title.textContent = "PC 命令需要确认";
	const explanation = document.createElement("p");
	explanation.textContent = "仅批准你下方看到的完整命令。命令参数也会一并执行。";
	const command = document.createElement("pre");
	command.textContent = approval.command;
	const id = document.createElement("small");
	id.textContent = `命令编号：${approval.commandId}`;
	const actions = document.createElement("div");
	actions.className = "command-approval-actions";
	const reject = document.createElement("button");
	reject.type = "button";
	reject.textContent = "拒绝";
	reject.addEventListener("click", () => void decideApproval(approval, false, actions));
	const approve = document.createElement("button");
	approve.type = "button";
	approve.className = "command-approval-allow";
	approve.textContent = "批准并执行";
	approve.addEventListener("click", () => void decideApproval(approval, true, actions));
	actions.append(reject, approve);
	card.append(title, explanation, command, id, actions);
	message.body.append(card);
	message.footer.prepend(messageTimestamp(approval.createdAt));
	message.body.append(message.footer);
	conversationContent.append(message.row);
}

function renderClarification(clarification) {
	const message = createMessage("assistant", "");
	const card = document.createElement("section");
	card.className = "clarification-card";
	card.setAttribute("aria-label", "等待你的补充信息");
	const title = document.createElement("strong");
	title.textContent = "Cooky 需要你补充信息";
	const question = document.createElement("p");
	question.className = "clarification-question";
	question.textContent = clarification.question;
	if (clarification.actionName) {
		const action = document.createElement("p");
		action.className = "clarification-action";
		action.textContent = `待确认操作：${clarification.actionName}`;
		card.append(title, question, action);
	} else {
		card.append(title, question);
	}
	const form = document.createElement("form");
	form.className = "clarification-reply-form";
	const warning = document.createElement("p");
	warning.className = "clarification-warning";
	warning.textContent = "请勿在此输入密码、API 密钥、令牌或验证码。";
	const reply = document.createElement("textarea");
	reply.name = "reply";
	reply.rows = 2;
	reply.maxLength = 4_000;
	reply.required = true;
	reply.placeholder = "输入补充信息";
	reply.setAttribute("aria-label", "补充信息");
	const submit = document.createElement("button");
	submit.type = "submit";
	submit.className = "proactive-submit";
	submit.textContent = "继续任务";
	form.append(reply, submit);
	form.addEventListener("submit", (event) => {
		event.preventDefault();
		const answer = reply.value.trim();
		if (answer) void replyToClarification(clarification, answer, submit);
	});
	card.append(warning, form);
	message.body.append(card);
	message.footer.prepend(messageTimestamp(clarification.createdAt));
	message.body.append(message.footer);
	conversationContent.append(message.row);
}

async function replyToClarification(clarification, reply, button) {
	button.disabled = true;
	button.textContent = "正在继续…";
	try {
		await readJson(await fetch(`/api/clarifications/${encodeURIComponent(clarification.callId)}`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ conversationId: clarification.conversationId, requestId: clarification.requestId, taskId: clarification.taskId, reply }),
		}));
		pendingClarifications = pendingClarifications.filter((item) => item.callId !== clarification.callId);
		renderConversation();
		await loadTasks();
		void loadClarifications();
	} catch (error) {
		button.disabled = false;
		button.textContent = "继续任务";
		formMessage.textContent = error instanceof Error ? error.message : "无法提交补充信息。";
	}
}

async function decideApproval(approval, approved, actions) {
	for (const button of actions.querySelectorAll("button")) button.disabled = true;
	try {
		await readJson(await fetch(`/api/approvals/${encodeURIComponent(approval.commandId)}`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ command: approval.command, approved }),
		}));
		await loadApprovals();
	} catch (error) {
		for (const button of actions.querySelectorAll("button")) button.disabled = false;
		formMessage.textContent = error instanceof Error ? error.message : "无法提交审批决定。";
	}
}

function createWelcome() {
	const welcome = document.createElement("div");
	welcome.className = "welcome-state";
	welcome.id = "welcome-state";
	welcome.innerHTML = '<div class="welcome-symbol" aria-hidden="true"><img src="/pi-logo.jpg" alt=""></div><h1>今天有什么想做的？</h1><p>和 Cooky 对话，必要时再调用能力包完成任务。</p><div class="suggestion-grid"><button type="button" class="suggestion-card" data-prompt="帮我梳理一下这周最重要的三件事，并给出一个安排建议。"><span class="suggestion-icon icon-plan" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M4 15h12M5 12l3-3 2 2 5-6M12 5h3v3"/></svg></span><span><strong>安排计划</strong><small>梳理优先级，明确下一步</small></span></button><button type="button" class="suggestion-card" data-prompt="解释一下 agent loop 是什么，并用一个简短例子说明。"><span class="suggestion-icon icon-think" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M10 3a6 6 0 0 0-3.7 10.7V17h7.4v-3.3A6 6 0 0 0 10 3Zm-2 16h4M8 8a2 2 0 1 1 3.7 1c-.8.6-1.7 1-1.7 2"/></svg></span><span><strong>解释概念</strong><small>把复杂问题讲清楚</small></span></button><button type="button" class="suggestion-card" data-prompt="搜索近期关于个人 AI agent 的重要进展，并列出来源。" data-plugin="research"><span class="suggestion-icon icon-search" aria-hidden="true"><svg viewBox="0 0 20 20"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m12.5 12.5 4 4"/></svg></span><span><strong>搜索最新信息</strong><small>按需启用公开网页搜索能力包</small></span></button><button type="button" class="suggestion-card" data-prompt="帮我把下面这段话改写得更清晰、简洁一些："><span class="suggestion-icon icon-write" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="m4 14.5 9.7-9.7 2.5 2.5L6.5 17H4v-2.5ZM12.5 6l2.5 2.5M4 4h5"/></svg></span><span><strong>整理文字</strong><small>起草、改写或提炼重点</small></span></button></div>';
	return welcome;
}

function renderSources(parent, sources, taskId) {
	if (!sources.length) return;
	const section = document.createElement("details");
	section.className = "message-sources";
	const disclosureKey = `pi.personal-agent.sources-open.${taskId}`;
	section.open = sessionStorage.getItem(disclosureKey) === "true";
	section.addEventListener("toggle", () => {
		if (section.open) sessionStorage.setItem(disclosureKey, "true");
		else sessionStorage.removeItem(disclosureKey);
	});
	const summary = document.createElement("summary");
	const heading = document.createElement("span");
	heading.className = "source-summary-title";
	heading.textContent = "来源";
	const count = document.createElement("span");
	count.className = "source-count";
	count.textContent = String(sources.length);
	heading.append(count);
	const disclosure = document.createElement("span");
	disclosure.className = "source-disclosure";
	const expandLabel = document.createElement("span");
	expandLabel.className = "source-expand-label";
	expandLabel.textContent = "展开";
	const collapseLabel = document.createElement("span");
	collapseLabel.className = "source-collapse-label";
	collapseLabel.textContent = "收起";
	const chevron = document.createElement("span");
	chevron.className = "source-chevron";
	chevron.setAttribute("aria-hidden", "true");
	chevron.innerHTML = '<svg viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg>';
	disclosure.append(expandLabel, collapseLabel, chevron);
	summary.append(heading, disclosure);
	const list = document.createElement("ul");
	for (const source of sources) {
		const item = document.createElement("li");
		const link = document.createElement("a");
		const safeUrl = sourceUrl(source.url);
		link.textContent = source.title || source.url;
		if (safeUrl) {
			link.href = safeUrl;
			link.target = "_blank";
			link.rel = "noopener noreferrer";
		} else {
			link.className = "source-link-invalid";
		}
		item.append(link);
		if (source.snippet) {
			const snippet = document.createElement("p");
			snippet.textContent = source.snippet;
			item.append(snippet);
		}
		list.append(item);
	}
	section.append(summary, list);
	parent.append(section);
}

function sourceUrl(value) {
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
	} catch {
		return undefined;
	}
}

function setSearchEnabled(enabled) {
	searchEnabled = enabled;
	for (const toggle of document.querySelectorAll("#research-toggle, #worker-research-toggle")) {
		toggle.setAttribute("aria-pressed", String(enabled));
		toggle.hidden = !enabled;
		toggle.classList.toggle("is-enabled", enabled);
		toggle.querySelector(".plugin-chip-state").textContent = enabled ? "已选择" : "";
	}
	const pluginEnable = document.querySelector("#plugin-enable");
	if (pluginEnable) {
		pluginEnable.setAttribute("aria-pressed", String(enabled));
		pluginEnable.textContent = enabled ? "已在对话中启用" : "在对话中启用";
	}
	updatePluginMenuSearchSelection();
}

function updatePluginMenuSearchSelection() {
	for (const check of document.querySelectorAll("#plugin-menu-search .plugin-menu-check, #worker-plugin-menu-search .plugin-menu-check")) check.hidden = !searchEnabled;
}

function updateCharacterCount() {
	charCount.textContent = `${requestInput.value.length} / 4000`;
	requestInput.style.height = "auto";
	requestInput.style.height = `${Math.min(requestInput.scrollHeight, 220)}px`;
	submitButton.disabled = requestInput.value.trim().length === 0;
	updateWorkerComposerState();
}

function updateWorkerComposerState() {
	workerCharCount.textContent = `${workerRequestInput.value.length} / 4000`;
	workerRequestInput.style.height = "auto";
	workerRequestInput.style.height = `${Math.min(workerRequestInput.scrollHeight, 220)}px`;
	workerSubmitButton.disabled = workerRequestInput.value.trim().length === 0;
}

function openConversation(conversationId, historyMode = "push") {
	closeWorkerContext();
	conversationSelectionInitialized = true;
	conversationNavigationVersion++;
	selectedConversationId = conversationId;
	if (conversationId === "coordinator-overview" || conversationId.startsWith("main-conversation-")) {
		coordinatorOverviewLoadingConversationId = conversationId;
		coordinatorOverviewLoaded = false;
	}
	showView("chat", "restore");
	updateUrlState(historyMode);
	renderConversation();
	renderHistory();
	updateCharacterCount();
	connectConversationStream(conversationId);
	if (conversationId === "coordinator-overview" || conversationId.startsWith("main-conversation-")) void loadCoordinatorOverview();
}

function newConversation(historyMode = "push") {
	conversationSelectionInitialized = true;
	conversationNavigationVersion++;
	selectedConversationId = null;
	coordinatorOverview = undefined;
	coordinatorOverviewLoaded = false;
	eventStream?.close();
	eventStream = undefined;
	streamedConversationId = undefined;
	clearInterval(pollTimer);
	showView("chat", "restore");
	updateUrlState(historyMode);
	renderHistory();
	renderConversation();
	requestInput.value = "";
	updateCharacterCount();
	requestInput.focus();
}

function conversationsForId(conversationId) {
	return tasks.filter((task) => (task.conversationId || task.id) === conversationId);
}

function updateTask(updated) {
	const index = tasks.findIndex((task) => task.id === updated.id);
	if (index < 0) tasks.push(updated);
	else tasks[index] = { ...updated, createdAt: tasks[index].createdAt };
	if (updated.id.startsWith("overview-task-") && updated.coordinatedTaskId && coordinatorOverview) {
		coordinatorOverview = {
			...coordinatorOverview,
			tasks: coordinatorOverview.tasks.map((task) => task.id === updated.coordinatedTaskId
				? { ...task, state: updated.state, updatedAt: updated.updatedAt, ...(updated.summary === undefined ? {} : { summary: updated.summary }), ...(updated.failure === undefined ? {} : { failure: updated.failure }), ...(updated.steps === undefined ? {} : { steps: updated.steps }) }
				: task),
		};
	}
	const conversationId = updated.conversationId || updated.id;
	const entry = allConversationEntries.find((item) => item.conversationId === conversationId);
	if (entry) {
		entry.recency = updated.updatedAt;
		if (updated.conversationTitle) entry.title = updated.conversationTitle;
	}
	renderHistory();
	if ((updated.conversationId || updated.id) === selectedConversationId) {
		renderConversation();
		updateCharacterCount();
	}
	if (tasks.find((task) => task.id === selectedWorkerContextTaskId)?.conversationId === conversationId) renderWorkerContext();
}

async function readJson(response) {
	const body = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `请求失败 (${response.status})`);
	return body;
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readPendingSubmission() {
	try {
		const value = JSON.parse(localStorage.getItem(pendingSubmissionKey) || "null");
		if (
			value &&
			typeof value.requestId === "string" &&
			typeof value.request === "string" &&
			(value.mode === "chat" || value.mode === "research") &&
			(value.conversationId === undefined || typeof value.conversationId === "string") &&
			(value.createConversation === undefined || value.createConversation === true) &&
			(value.delivery === undefined || value.delivery === "steer" || value.delivery === "followUp")
		) return { requestId: value.requestId, request: value.request, mode: value.mode, ...(value.conversationId === undefined ? {} : { conversationId: value.conversationId }), ...(value.createConversation === true ? { createConversation: true } : {}) };
	} catch {
		// Ignore malformed local storage and allow the normal chat UI to load.
	}
	return undefined;
}

function isResearchTask(value) {
	return value && typeof value === "object" && typeof value.id === "string" && typeof value.conversationId === "string" &&
		(value.conversationTitle === undefined || typeof value.conversationTitle === "string");
}

function replaceConversationTasks(conversationId, snapshot) {
	if (!Array.isArray(snapshot) || !snapshot.every(isResearchTask)) {
		void loadTasks();
		return;
	}
	tasks = mergeConversationTaskSnapshot(conversationId, snapshot);
	renderHistory();
	if (tasks.find((task) => task.id === selectedWorkerContextTaskId)?.conversationId === conversationId) renderWorkerContext();
	if (conversationId === selectedConversationId) {
		renderConversation();
		updateCharacterCount();
	}
}

function mergeTaskSnapshot(snapshot, existingTasks = tasks) {
	const optimisticTasks = existingTasks.filter((task) => task.optimisticSubmission === true);
	const existingById = new Map(existingTasks.map((task) => [task.id, task]));
	const optimisticByRequestId = new Map(optimisticTasks.map((task) => [task.optimisticRequestId, task]));
	const snapshotTasks = snapshot.map((task) => {
		const existing = existingById.get(task.id);
		const optimistic = optimisticByRequestId.get(task.id) ?? optimisticTasks.find((item) => item.id === task.id);
		const previous = existing ?? optimistic;
		if (!previous) return task;
		if (optimistic) optimisticByRequestId.delete(optimistic.optimisticRequestId);
		return { ...task, createdAt: previous.createdAt };
	});
	const remainingOptimisticTasks = optimisticTasks.filter((task) => optimisticByRequestId.has(task.optimisticRequestId));
	return [...snapshotTasks, ...remainingOptimisticTasks].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

function mergeConversationTaskSnapshot(conversationId, snapshot) {
	const existingConversationTasks = tasks.filter((task) => (task.conversationId || task.id) === conversationId);
	return [
		...tasks.filter((task) => (task.conversationId || task.id) !== conversationId),
		...mergeTaskSnapshot(snapshot.filter((task) => task.conversationId === conversationId), existingConversationTasks),
	];
}

function nextConversationMessageTime(conversationId) {
	const latestCreatedAt = tasks
		.filter((task) => (task.conversationId || task.id) === conversationId)
		.reduce((latest, task) => task.createdAt > latest ? task.createdAt : latest, "");
	const latestTime = Date.parse(latestCreatedAt);
	return new Date(Math.max(Date.now(), Number.isNaN(latestTime) ? 0 : latestTime + 1)).toISOString();
}

function loadTasks() {
	if (taskListRefreshPromise) return taskListRefreshPromise;
	taskListRefreshPromise = refreshTasks().finally(() => { taskListRefreshPromise = undefined; });
	return taskListRefreshPromise;
}

async function loadTasksAfterCoordinatorReply() {
	if (taskListRefreshPromise) await taskListRefreshPromise;
	await loadTasks();
}

async function refreshTasks() {
	listRefreshing = true;
	try {
		const body = await readJson(await fetch("/api/tasks", { headers: { Accept: "application/json" } }));
		const snapshot = Array.isArray(body) ? body : Array.isArray(body.tasks) ? body.tasks : [];
		tasks = mergeTaskSnapshot(snapshot);
		try {
			const entries = await readJson(await fetch("/api/conversations", { headers: { Accept: "application/json" } }));
			allConversationEntries = entries.map((item) => ({ conversationId: item.conversationId, title: item.title || "主对话", recency: item.recency || "" }));
			mainConversationEntries = allConversationEntries.filter((item) => item.conversationId === "coordinator-overview" || item.conversationId.startsWith("main-conversation-"));
		} catch { mainConversationEntries = []; allConversationEntries = []; }
		if ((selectedConversationId === "coordinator-overview" || selectedConversationId?.startsWith("main-conversation-") || !coordinatorOverviewLoaded && tasks.some((task) => task.conversationId === "coordinator-overview")) && !(pendingSubmission?.createConversation === true && pendingSubmission.conversationId === selectedConversationId))
			await loadCoordinatorOverview();
		setConnection(true, "服务已连接");
		if (!conversationSelectionInitialized) {
			conversationSelectionInitialized = true;
			if (legacyTaskId) {
				const legacyTask = tasks.find((task) => task.id === legacyTaskId);
				if (legacyTask) selectedConversationId = legacyTask.conversationId || legacyTask.id;
			}
			if (!selectedConversationId && activeView === "chat") selectedConversationId = conversations()[0]?.id ?? null;
		}
		renderHistory();
		renderConversation();
		if (!workerContextPanel.hidden) renderWorkerContext();
		updateCharacterCount();
		if (selectedConversationId) connectConversationStream(selectedConversationId);
		else scheduleTaskRefresh();
	} catch (error) {
		setConnection(false, "服务未连接");
		taskList.replaceChildren();
		const retry = document.createElement("button");
		retry.type = "button";
		retry.className = "history-error";
		retry.textContent = error instanceof Error ? `${error.message} · 重试` : "无法加载对话 · 重试";
		retry.addEventListener("click", loadTasks);
		taskList.append(retry);
		scheduleTaskRefresh();
	} finally {
		listRefreshing = false;
		if (!initialMainConversationLoadSettled) {
			initialMainConversationLoadSettled = true;
			document.documentElement.classList.remove("is-loading-initial-main-conversation");
		}
	}
}

async function loadCoordinatorOverview() {
	let loaded = false;
	const requestedId = selectedConversationId || "coordinator-overview";
	coordinatorOverviewLoadingConversationId = requestedId;
	try {
		const response = await fetch(`/api/coordinator/overview?conversationId=${encodeURIComponent(requestedId)}`, { headers: { Accept: "application/json" } });
		if (response.status === 404) {
			coordinatorOverview = undefined;
			loaded = true;
			if (selectedConversationId === requestedId) {
				selectedConversationId = null;
				updateUrlState("replace");
			}
		} else {
			coordinatorOverview = await readJson(response);
			const value = coordinatorOverview;
			const messages = value.messages.map((message) => ({ id: message.kind === "task_completion" ? `overview-task-completion-${message.taskId}` : `overview-message-${message.id}`, conversationId: value.conversationId, mode: "chat", request: message.request, conversationTitle: value.title, state: "succeeded", createdAt: message.createdAt, updatedAt: message.createdAt, summary: message.response, sources: [], ...(message.kind === "task_cancelled" ? { responseDiscarded: true } : {}), ...(message.kind === "task_completion" || message.kind === "task_cancelled" || message.taskId === undefined ? {} : { coordinatedTaskId: message.taskId }), ...(message.completionNotice === undefined ? {} : { completionNotice: message.completionNotice }) }));
			tasks = mergeConversationTaskSnapshot(value.conversationId, messages);
			loaded = true;
		}
	} catch {
		coordinatorOverview = undefined;
	} finally {
		if (loaded) coordinatorOverviewLoaded = true;
		if (coordinatorOverviewLoadingConversationId === requestedId) coordinatorOverviewLoadingConversationId = undefined;
		if (loaded && (selectedConversationId === requestedId || selectedConversationId === null)) renderConversation();
	}
}

function connectConversationStream(conversationId) {
	if (streamedConversationId === conversationId && eventStream) return;
	eventStream?.close();
	eventStream = undefined;
	streamedConversationId = conversationId;
	clearInterval(pollTimer);
	if (!("EventSource" in window)) {
		scheduleTaskRefresh();
		return;
	}
	eventStream = new EventSource(`/api/conversations/${encodeURIComponent(conversationId)}/events`);
	eventStream.addEventListener("snapshot", (event) => {
		try {
			const snapshot = JSON.parse(event.data);
			replaceConversationTasks(conversationId, snapshot);
			setConnection(true, "服务已连接");
		} catch {
			void loadTasks();
		}
	});
	eventStream.addEventListener("task", (event) => {
		try {
			const task = JSON.parse(event.data);
			if (!isResearchTask(task) || task.conversationId !== conversationId) return;
			updateTask(task);
			setConnection(true, "服务已连接");
		} catch {
			void loadTasks();
		}
	});
	eventStream.onerror = () => {
		setConnection(false, "正在重新连接");
		scheduleTaskRefresh();
	};
	eventStream.onopen = () => {
		setConnection(true, "服务已连接");
		clearInterval(pollTimer);
		pollTimer = undefined;
		void loadTasks();
	};
}

function connectWorkerContextStream(conversationId) {
	if (streamedWorkerContextConversationId === conversationId && workerContextEventStream) return;
	workerContextEventStream?.close();
	workerContextEventStream = undefined;
	streamedWorkerContextConversationId = conversationId;
	if (!("EventSource" in window)) return;
	workerContextEventStream = new EventSource(`/api/conversations/${encodeURIComponent(conversationId)}/events`);
	workerContextEventStream.addEventListener("snapshot", (event) => {
		try {
			const snapshot = JSON.parse(event.data);
			replaceConversationTasks(conversationId, snapshot);
		} catch {
			void loadTasks();
		}
	});
	workerContextEventStream.addEventListener("task", (event) => {
		try {
			const task = JSON.parse(event.data);
			if (!isResearchTask(task) || task.conversationId !== conversationId) return;
			updateTask(task);
		} catch {
			void loadTasks();
		}
	});
	workerContextEventStream.onerror = () => void loadTasks();
}

function scheduleTaskRefresh() {
	if (!pollTimer) pollTimer = setInterval(() => {
		void loadTasks();
		void loadApprovals();
	}, 5000);
}

async function loadApprovals() {
	try {
		const body = await readJson(await fetch("/api/approvals", { headers: { Accept: "application/json" } }));
		const nextApprovals = Array.isArray(body) ? body : [];
		if (JSON.stringify(nextApprovals) !== JSON.stringify(pendingApprovals)) {
			pendingApprovals = nextApprovals;
			if (selectedConversationId) renderConversation();
		}
		await loadClarifications();
	} catch {
		// The task conversation remains usable when approval polling is temporarily unavailable.
	}
}

async function loadClarifications() {
	try {
		const body = await readJson(await fetch("/api/clarifications", { headers: { Accept: "application/json" } }));
		const nextClarifications = Array.isArray(body) ? body : [];
		if (JSON.stringify(nextClarifications) === JSON.stringify(pendingClarifications)) return;
		pendingClarifications = nextClarifications;
		if (selectedConversationId) renderConversation();
	} catch {
		// Pending tasks remain usable when clarification polling is temporarily unavailable.
	}
}

function persistPendingSubmission(submission) {
	try {
		localStorage.setItem(pendingSubmissionFollowNavigationKey, String(pendingSubmissionShouldFollowNavigation));
		localStorage.setItem(pendingSubmissionKey, JSON.stringify(submission));
		return true;
	} catch {
		formMessage.textContent = "浏览器无法保存待发送消息，请检查本地存储后重试。";
		if (!pendingSubmissionShouldFollowNavigation) workerFormMessage.textContent = formMessage.textContent;
		return false;
	}
}

function clearPendingSubmission(requestId) {
	if (pendingSubmission?.requestId !== requestId) return;
	pendingSubmission = undefined;
	pendingSubmissionShouldFollowNavigation = true;
	pendingSubmissionNavigationVersion = conversationNavigationVersion;
	clearTimeout(pendingRetryTimer);
	pendingRetryTimer = undefined;
	pendingRetryDelay = 1000;
	try {
		localStorage.removeItem(pendingSubmissionKey);
		localStorage.removeItem(pendingSubmissionFollowNavigationKey);
	} catch {
		// A stale request ID is safe to replay because the server deduplicates it.
	}
	updateCharacterCount();
}

function schedulePendingSubmissionRetry() {
	if (pendingRetryTimer || pendingSubmission === undefined) return;
	pendingRetryTimer = setTimeout(() => {
		pendingRetryTimer = undefined;
		void sendPendingSubmission();
	}, pendingRetryDelay);
	pendingRetryDelay = Math.min(pendingRetryDelay * 2, 30_000);
}

async function readSubmittedTask(response, onResponseUpdate) {
	if (!response.headers.get("content-type")?.includes("text/event-stream")) return response.json();
	const reader = response.body?.getReader();
	if (!reader) throw new Error("服务未返回对话流。");
	const decoder = new TextDecoder();
	let buffer = "";
	while (true) {
		const { done, value } = await reader.read();
		buffer += decoder.decode(value, { stream: !done });
		let boundary = buffer.indexOf("\n\n");
		while (boundary >= 0) {
			const block = buffer.slice(0, boundary);
			buffer = buffer.slice(boundary + 2);
			const event = block.split("\n").find((line) => line.startsWith("event: "))?.slice(7);
			const data = block.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
			if (event === "delta") {
				const payload = JSON.parse(data);
				if (isPlainObject(payload) && typeof payload.text === "string") onResponseUpdate(payload.text);
			} else if (event === "result") return JSON.parse(data);
			else if (event === "error") {
				const payload = JSON.parse(data);
				throw new Error(isPlainObject(payload) && typeof payload.error === "string" ? payload.error : "主对话暂时无法回复。");
			}
			boundary = buffer.indexOf("\n\n");
		}
		if (done) break;
	}
	throw new Error("主对话流提前结束。");
}

async function sendPendingSubmission() {
	if (pendingSubmission === undefined || pendingSubmissionSending.has(pendingSubmission.requestId)) return;
	const submission = pendingSubmission;
	const submissionShouldFollowNavigation = pendingSubmissionShouldFollowNavigation;
	const submissionNavigationVersion = pendingSubmissionNavigationVersion;
	pendingSubmissionSending.add(submission.requestId);
	const submissionUsesWorkerComposer = !submissionShouldFollowNavigation;
	const coordinatorConversation = submissionShouldFollowNavigation && (submission.conversationId === "coordinator-overview" || submission.conversationId?.startsWith("main-conversation-"));
	const optimisticTaskId = coordinatorConversation ? `overview-message-${submission.requestId}` : `pending-${submission.requestId}`;
	const existingOptimisticTask = tasks.find((task) => task.id === optimisticTaskId);
	const optimisticCreatedAt = existingOptimisticTask?.createdAt ?? nextConversationMessageTime(submission.conversationId ?? selectedConversationId ?? "coordinator-overview");
	if (!existingOptimisticTask) {
		const optimisticTask = {
			id: optimisticTaskId,
			optimisticRequestId: submission.requestId,
			optimisticSubmission: true,
			conversationId: submission.conversationId ?? selectedConversationId ?? "coordinator-overview",
			mode: submission.mode,
			request: submission.request,
			state: "running",
			createdAt: optimisticCreatedAt,
			updatedAt: new Date().toISOString(),
			summary: "",
			sources: [],
		};
		rememberConversationTurn(optimisticTask, submission.requestId);
		updateTask(optimisticTask);
	}
	if (submissionUsesWorkerComposer && workerRequestInput.value.trim() === submission.request) workerRequestInput.value = "";
	if (submissionShouldFollowNavigation && requestInput.value.trim() === submission.request) requestInput.value = "";
	formMessage.textContent = "已发送给 Cooky。";
	if (submissionUsesWorkerComposer) workerFormMessage.textContent = formMessage.textContent;
	submitButton.classList.add("is-loading");
	workerSubmitButton.classList.add("is-loading");
	submitButton.setAttribute("aria-label", "正在发送");
	workerSubmitButton.setAttribute("aria-label", "正在发送");
	updateCharacterCount();
	try {
		if (submission.createConversation) {
			const created = await readJson(await fetch("/api/coordinator/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json", Accept: "application/json" },
				body: JSON.stringify({ conversationId: submission.conversationId }),
				signal: AbortSignal.timeout(20_000),
			}));
			submission.conversationId = created.conversationId;
			delete submission.createConversation;
			if (pendingSubmission?.requestId === submission.requestId && !persistPendingSubmission(submission)) throw new Error("无法保存待发送消息状态。");
			coordinatorOverview = created;
			coordinatorOverviewLoaded = true;
			connectConversationStream(created.conversationId);
			renderConversation();
		}
		const response = await fetch("/api/tasks", {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: coordinatorConversation ? "text/event-stream" : "application/json" },
			body: JSON.stringify(submission),
			signal: AbortSignal.timeout(20_000),
		});
		if (response.status >= 400 && response.status < 500) {
			const body = await response.json().catch(() => ({}));
			clearPendingSubmission(submission.requestId);
			tasks = tasks.filter((task) => task.id !== optimisticTaskId);
			renderHistory();
			if (submission.conversationId === selectedConversationId) renderConversation();
			formMessage.textContent = typeof body.error === "string" ? body.error : `请求失败 (${response.status})`;
			if (submissionUsesWorkerComposer) workerFormMessage.textContent = formMessage.textContent;
			return;
		}
		if (!response.ok) throw new Error(`服务暂不可用 (${response.status})`);
		clearPendingSubmission(submission.requestId);
		const task = await readSubmittedTask(response, (text) => {
			const current = tasks.find((item) => item.id === optimisticTaskId);
			if (current) updateTask({ ...current, summary: text, state: "running", updatedAt: new Date().toISOString() });
		});
		if (!isResearchTask(task)) throw new Error("服务未返回有效任务，正在使用相同请求编号重试。");
		if (coordinatorConversation) await loadTasksAfterCoordinatorReply();
		const shouldFollowSubmission = submissionShouldFollowNavigation && submissionNavigationVersion === conversationNavigationVersion;
		const continuingFromProactiveHistory = shouldFollowSubmission && activeView === "proactive" && proactiveScreen === "detail";
		if (shouldFollowSubmission) {
			conversationSelectionInitialized = true;
			selectedConversationId = task.conversationId;
			if (continuingFromProactiveHistory) {
				proactiveScreen = "home";
				selectedProactiveTaskId = undefined;
				openConversation(task.conversationId);
			} else updateUrlState("push");
		}
		tasks = tasks.filter((item) => item.id !== optimisticTaskId || item.id === task.id);
		updateWorkerComposerState();
		rememberConversationTurn({ ...task, createdAt: optimisticCreatedAt }, submission.requestId);
		updateTask({ ...task, createdAt: optimisticCreatedAt });
		if (shouldFollowSubmission && !continuingFromProactiveHistory) connectConversationStream(task.conversationId);
		formMessage.textContent = "已发送给 Cooky。";
		if (submissionUsesWorkerComposer) workerFormMessage.textContent = formMessage.textContent;
	} catch (error) {
		setConnection(false, "消息待重试");
		if (pendingSubmission?.requestId === submission.requestId) {
			formMessage.textContent = "消息已保留，服务恢复后会自动重试。";
			if (!submissionShouldFollowNavigation) workerFormMessage.textContent = formMessage.textContent;
			schedulePendingSubmissionRetry();
		} else {
			formMessage.textContent = "消息已发送，正在恢复回复连接。";
		}
	} finally {
		pendingSubmissionSending.delete(submission.requestId);
		submitButton.classList.remove("is-loading");
		workerSubmitButton.classList.remove("is-loading");
		submitButton.setAttribute("aria-label", "发送消息");
		workerSubmitButton.setAttribute("aria-label", "发送消息");
		updateCharacterCount();
	}
}

async function loadConfiguration() {
	const fields = { modelId: "#config-model-id", modelEndpoint: "#config-model-endpoint", searchEndpoint: "#config-search-endpoint", permissionClassifierModelId: "#config-permission-model-id", permissionClassifierModelEndpoint: "#config-permission-model-endpoint" };
	const loadedPermissionModeVersion = permissionModeSaveVersion;
	document.querySelector("#settings-error").textContent = "";
	document.querySelector("#settings-error").classList.remove("is-success");
	try {
		const config = await readJson(await fetch("/api/config", { headers: { Accept: "application/json" } }));
		for (const [key, selector] of Object.entries(fields)) document.querySelector(selector).textContent = config[key] || "未配置";
		if (loadedPermissionModeVersion === permissionModeSaveVersion) {
			updateComposerPermissionMode(config.permissionMode);
		}
		setCredentialStatus("#config-model-credential", config.modelCredentialConfigured);
		setCredentialStatus("#config-search-credential", config.searchCredentialConfigured);
		setCredentialStatus("#config-permission-model-credential", config.permissionClassifierCredentialConfigured);
		searchServiceReady = Boolean(config.searchEndpoint);
		updateSearchPackageStatus();
	} catch (error) {
		for (const selector of Object.values(fields)) document.querySelector(selector).textContent = "暂不可用";
		for (const selector of ["#config-model-credential", "#config-search-credential", "#config-permission-model-credential"]) document.querySelector(selector).textContent = "无法读取状态";
		document.querySelector("#settings-error").textContent = error instanceof Error ? error.message : "无法读取运行配置。";
		searchServiceReady = false;
		updateSearchPackageStatus("无法检查配置");
	}
}

function updateComposerPermissionMode(mode) {
	for (const trigger of document.querySelectorAll("#permission-mode-trigger, #worker-permission-mode-trigger")) trigger.classList.toggle("is-auto-mode", mode === "auto");
	for (const triggerLabel of document.querySelectorAll("#permission-mode-trigger-label, #worker-permission-mode-trigger-label")) triggerLabel.textContent = mode === "auto" ? "Auto mode" : "人工审批";
	for (const option of document.querySelectorAll("[data-permission-mode]")) {
		option.setAttribute("aria-checked", String(option.dataset.permissionMode === mode));
	}
}

async function persistPermissionMode(mode) {
	permissionModeSaveVersion++;
	for (const trigger of document.querySelectorAll("#permission-mode-trigger, #worker-permission-mode-trigger")) trigger.disabled = true;
	try {
		const result = await readJson(await fetch("/api/permission-mode", {
			method: "PUT",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ permissionMode: mode }),
		}));
		updateComposerPermissionMode(result.permissionMode);
		return true;
	} catch {
		void loadConfiguration();
		return false;
	} finally {
		for (const trigger of document.querySelectorAll("#permission-mode-trigger, #worker-permission-mode-trigger")) trigger.disabled = false;
	}
}

async function chooseComposerPermissionMode(mode) {
	if (await persistPermissionMode(mode)) closeComposerPermissionMenu();
}

function closeComposerPermissionMenu() {
	for (const menu of document.querySelectorAll("#composer-permission-menu, #worker-composer-permission-menu")) menu.hidden = true;
	for (const trigger of document.querySelectorAll("#permission-mode-trigger, #worker-permission-mode-trigger")) trigger.setAttribute("aria-expanded", "false");
}

async function openConnectionSettingsDialog(kind) {
	editingConnectionKind = kind;
	const error = document.querySelector("#model-settings-error");
	error.textContent = "";
	const modelIdField = document.querySelector("#model-settings-id");
	const modelIdLabel = document.querySelector("#model-settings-id-label");
	const isSearch = kind === "search";
	const isModel = kind === "model";
	document.querySelector("#model-settings-heading").textContent = isSearch ? "编辑公开搜索连接" : isModel ? "编辑模型连接" : "编辑安全分类器模型";
	modelIdField.hidden = isSearch;
	modelIdLabel.hidden = isSearch;
	modelIdField.required = !isSearch;
	modelIdLabel.textContent = isModel ? "模型 ID" : "分类器模型 ID";
	document.querySelector("#model-settings-endpoint-label").textContent = isSearch ? "MCP 服务地址" : "服务地址";
	document.querySelector("#model-settings-api-key-label").textContent = isModel ? "API key" : "API key";
	document.querySelector(".model-settings-hint").textContent = "留空会保留当前密钥。密钥不会显示在页面上。";
	modelIdField.value = "";
	document.querySelector("#model-settings-endpoint").value = "";
	document.querySelector("#model-settings-api-key").value = "";
	try {
		const config = await readJson(await fetch("/api/config", { headers: { Accept: "application/json" } }));
		modelIdField.value = isModel ? config.modelId ?? "" : isSearch ? "" : config.permissionClassifierModelId ?? "";
		document.querySelector("#model-settings-endpoint").value = isModel ? config.modelEndpoint ?? "" : isSearch ? config.searchEndpoint ?? "" : config.permissionClassifierModelEndpoint ?? "";
		document.querySelector("#model-settings-dialog").showModal();
	} catch (failure) {
		error.textContent = failure instanceof Error ? failure.message : "无法读取当前模型配置。";
		document.querySelector("#model-settings-dialog").showModal();
	}
}

async function saveConnectionSettings(event) {
	event.preventDefault();
	const form = document.querySelector("#model-settings-form");
	const saveButton = document.querySelector("#save-model-settings");
	const error = document.querySelector("#model-settings-error");
	const apiKey = document.querySelector("#model-settings-api-key").value;
	const modelId = document.querySelector("#model-settings-id").value.trim();
	const endpoint = document.querySelector("#model-settings-endpoint").value.trim();
	const isSearch = editingConnectionKind === "search";
	const isModel = editingConnectionKind === "model";
	const requestBody = isSearch ? { endpoint, apiKey } : { modelId, endpoint, apiKey };
	saveButton.disabled = true;
	error.textContent = "正在保存…";
	try {
		const endpointPath = isModel ? "/api/model-settings" : isSearch ? "/api/search-settings" : "/api/permission-model-settings";
		const result = await readJson(await fetch(endpointPath, {
			method: "PUT",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify(requestBody),
		}));
		if (isModel) {
			document.querySelector("#config-model-id").textContent = result.modelId || "未配置";
			document.querySelector("#config-model-endpoint").textContent = result.modelEndpoint || "未配置";
			setCredentialStatus("#config-model-credential", result.modelCredentialConfigured);
		} else if (isSearch) {
			document.querySelector("#config-search-endpoint").textContent = result.searchEndpoint || "未配置";
			setCredentialStatus("#config-search-credential", result.searchCredentialConfigured);
			searchServiceReady = Boolean(result.searchEndpoint);
			updateSearchPackageStatus();
		} else {
			document.querySelector("#config-permission-model-id").textContent = result.permissionClassifierModelId || "未配置";
			document.querySelector("#config-permission-model-endpoint").textContent = result.permissionClassifierModelEndpoint || "未配置";
			setCredentialStatus("#config-permission-model-credential", result.permissionClassifierCredentialConfigured);
		}
		const settingsStatus = document.querySelector("#settings-error");
		settingsStatus.textContent = "配置已安全写入 env 文件并立即应用；后续请求会使用新配置。";
		settingsStatus.classList.add("is-success");
		error.textContent = "";
		document.querySelector("#model-settings-dialog").close();
		form.reset();
	} catch (failure) {
		error.textContent = failure instanceof Error ? failure.message : "无法保存模型配置。";
	} finally {
		saveButton.disabled = false;
	}
}

function updateSearchPackageStatus(message) {
	const status = document.querySelector("#plugin-ready");
	if (!status) return;
	status.textContent = message ?? (searchServiceReady ? "服务已配置" : "等待服务配置");
	status.classList.toggle("is-ready", searchServiceReady && message === undefined);
}

function showCapabilityImportMode(mode) {
	const localMode = mode === "local";
	for (const [tabId, panelId, isSelected] of [
		["#capability-import-local-tab", "#capability-import-local", localMode],
		["#capability-import-market-tab", "#capability-import-market", !localMode],
	]) {
		const tab = document.querySelector(tabId);
		tab.classList.toggle("is-active", isSelected);
		tab.setAttribute("aria-selected", String(isSelected));
		document.querySelector(panelId).hidden = !isSelected;
	}
	preflightCapabilityUploadButton.hidden = false;
	preflightCapabilityUploadButton.disabled = localMode ? capabilityPackageZip.files.length === 0 : document.querySelector("#capability-github-url").value.trim().length === 0;
}

async function openCapabilityImportDialog() {
	capabilityImportMessage.textContent = "";
	capabilityPackageZip.value = "";
	preflightCapabilityUploadButton.disabled = true;
	showCapabilityImportMode("local");
	capabilityImportDialog.showModal();
	await loadCapabilityMarkets();
}

async function loadCapabilityMarkets() {
	capabilityImportMessage.textContent = "正在读取能力包市场…";
	capabilityMarketPackages.replaceChildren();
	capabilityMarketSelect.replaceChildren(new Option("选择市场", ""));
	try {
		const result = await readJson(await fetch("/api/capability-markets", { headers: { Accept: "application/json" } }));
		capabilityMarkets = result.markets;
		for (const market of capabilityMarkets) capabilityMarketSelect.add(new Option(market.name, market.id));
		capabilityImportMessage.textContent = capabilityMarkets.length > 0
			? "请选择市场查看可导入的能力包。"
			: "当前没有配置能力包市场。你仍可粘贴 GitHub 仓库地址导入。";
	} catch (error) {
		capabilityMarkets = [];
		capabilityImportMessage.textContent = error instanceof Error ? error.message : "无法读取能力包市场。你仍可粘贴 GitHub 仓库地址导入。";
	}
}

function renderCapabilityMarketPackages(marketId) {
	capabilityMarketPackages.replaceChildren();
	const market = capabilityMarkets.find((item) => item.id === marketId);
	if (!market) return;
	if (market.packages.length === 0) {
		capabilityMarketPackages.append(createCapabilityText("p", "这个市场暂时没有可导入的能力包。"));
		return;
	}
	for (const packageInfo of market.packages) {
		const item = document.createElement("article");
		item.className = "capability-market-item";
		item.append(createCapabilityText("strong", packageInfo.name), createCapabilityText("p", packageInfo.description));
		if (packageInfo.signature) item.append(createCapabilityText("p", `市场声明的签名信息（未验证）：${packageInfo.signature}`));
		if (packageInfo.marketReview) item.append(createCapabilityText("p", `市场审核信息：${packageInfo.marketReview}`));
		const button = createCapabilityButton("安装", () => void preflightGitHubPackage(packageInfo.repositoryUrl));
		item.append(button);
		capabilityMarketPackages.append(item);
	}
}

async function preflightGitHubPackage(repositoryUrl) {
	capabilityImportMessage.textContent = "正在检查 GitHub 仓库…";
	try {
		const preflight = await readJson(await fetch("/api/capability-package-imports/github", {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ repositoryUrl }),
		}));
		showImportedCapabilityPlan(preflight);
	} catch (error) {
		capabilityImportMessage.textContent = error instanceof Error ? error.message : "无法检查 GitHub 仓库。";
	}
}

async function preflightLocalCapabilityPackage() {
	const file = capabilityPackageZip.files[0];
	if (!file) return;
	if (file.size > 10 * 1024 * 1024) {
		capabilityImportMessage.textContent = "ZIP 文件不能超过 10 MB。";
		return;
	}
	preflightCapabilityUploadButton.disabled = true;
	capabilityImportMessage.textContent = "正在检查本地能力包…";
	try {
		const archiveBase64 = await fileToBase64(file);
		const preflight = await readJson(await fetch("/api/capability-package-imports/local", {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ archiveBase64 }),
		}));
		showImportedCapabilityPlan(preflight);
	} catch (error) {
		capabilityImportMessage.textContent = error instanceof Error ? error.message : "无法检查本地能力包。";
	} finally {
		preflightCapabilityUploadButton.disabled = capabilityPackageZip.files.length === 0;
	}
}

async function fileToBase64(file) {
	const bytes = new Uint8Array(await file.arrayBuffer());
	let binary = "";
	const chunkSize = 0x8000;
	for (let offset = 0; offset < bytes.length; offset += chunkSize)
		binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
	return btoa(binary);
}

function showImportedCapabilityPlan(preflight) {
	if (preflight.plan?.ok === false) throw new Error(preflight.plan.error);
	if (preflight.plan.packages.length === 0) throw new Error("能力包计划为空，请检查来源内容。");
	pendingCapabilityInstallation = { kind: "import", importId: preflight.importId, plan: preflight.plan };
	setCapabilityInstallDialogAction("确认安装能力包", "安装");
	displayCapabilityInstallPlan(preflight.plan, preflight.package);
	capabilityImportMessage.textContent = "";
	capabilityImportDialog.close();
	capabilityInstallError.textContent = "";
	capabilityInstallDialog.showModal();
}

async function loadCapabilityPackages() {
	capabilityLoadMessage.textContent = "";
	try {
		const packages = (await readJson(await fetch("/api/capability-packages", { headers: { Accept: "application/json" } })))
			.filter((packageInfo) => packageInfo.id !== "pi/core");
		let packageUpdates = [];
		try {
			packageUpdates = await readJson(await fetch("/api/capability-package-updates", { headers: { Accept: "application/json" } }));
		} catch {
			// Update checks are passive; an unavailable source must not hide installed packages.
		}
		const updatesByPackageId = new Map(packageUpdates.map((item) => [item.packageId, item]));
		capabilityPackageList.replaceChildren();
		if (packages.length === 0) {
			capabilityPackageList.append(createCapabilityText("p", "当前没有可用的能力包。"));
			return;
		}
		for (const packageInfo of packages) {
			const card = document.createElement("article");
			card.className = "plugin-card capability-card";
			const top = document.createElement("div");
			top.className = "plugin-card-top";
			const isPublicSearch = packageInfo.id === "personal-agent/public-web-search";
			const icon = document.createElement("span");
			icon.className = "plugin-card-icon";
			if (isPublicSearch) {
				icon.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"></circle><path d="m12.5 12.5 4 4"></path></svg>';
			} else {
				icon.textContent = "◈";
			}
			const state = document.createElement("span");
			state.className = isPublicSearch
				? searchServiceReady ? "plugin-ready is-ready" : "plugin-ready"
				: packageInfo.installed ? "plugin-ready is-ready" : "plugin-ready";
			if (isPublicSearch) state.id = "plugin-ready";
			state.textContent = isPublicSearch
				? (packageInfo.installed ? (searchServiceReady ? "服务已配置" : "等待服务配置") : "已卸载")
				: packageInfo.installed ? "已安装" : `版本 ${packageInfo.version}`;
			const canUninstall = packageInfo.installed && packageInfo.id !== "pi/core" && (!packageInfo.builtIn || isPublicSearch);
			if (canUninstall) {
				const remove = createCapabilityButton("删除", () => void removeCapabilityPackage(packageInfo.id));
				remove.classList.add("capability-delete-button");
				top.append(icon, remove);
			} else top.append(icon, state);
			card.append(top, createCapabilityText("h2", packageInfo.name), createCapabilityText("p", packageInfo.purpose), createCapabilityText("p", `ID：${packageInfo.id}`));
			const capabilities = packageInfo.capabilities.map((item) => item.name).join("、") || "无独立操作";
			card.append(createCapabilityText("p", `包含能力：${capabilities}`));
			const footer = document.createElement("div");
			footer.className = "plugin-card-footer";
			footer.append(createCapabilityText("span", isPublicSearch ? "内置能力包 · MCP" : `${packageInfo.publisher ?? packageInfo.id.split("/")[0]} · ${packageInfo.version}`));
			if (packageInfo.installed) {
				const update = updatesByPackageId.get(packageInfo.id);
				if (update?.updateAvailable) {
					footer.append(createCapabilityButton(`更新到 ${update.latestCommit.slice(0, 7)}`, () => void updateCapabilityPackage(packageInfo, update)));
				}
				if (isPublicSearch) {
					const toggle = createCapabilityButton(searchEnabled ? "已在对话中启用" : "在对话中启用", () => setSearchEnabled(!searchEnabled));
					toggle.id = "plugin-enable";
					toggle.classList.add("plugin-enable");
					toggle.setAttribute("aria-pressed", String(searchEnabled));
					footer.append(toggle);
				}
				if (packageInfo.settingsPageAvailable) {
					footer.append(createCapabilityButton("设置", () => void openCapabilitySettings(packageInfo.id, packageInfo.name)));
				}
			} else {
				footer.append(createCapabilityButton("查看并安装", () => void reviewCapabilityPackage(packageInfo.id)));
			}
			card.append(footer);
			capabilityPackageList.append(card);
		}
	} catch (error) {
		capabilityLoadMessage.textContent = error instanceof Error ? error.message : "无法读取能力包目录。";
	}
}

async function updateCapabilityPackage(packageInfo, update) {
	const commit = update.latestCommit;
	if (!commit) return;
	capabilityLoadMessage.textContent = "正在检查更新内容…";
	try {
		const review = await readJson(await fetch(`/api/capability-packages/${encodeURIComponent(packageInfo.id)}/update/preflight`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ latestCommit: commit }),
		}));
		if (!review.plan.ok) throw new Error(review.plan.error);
		if (review.plan.packages.length === 0) throw new Error("更新计划为空。");
		pendingCapabilityInstallation = { kind: "update", packageId: packageInfo.id, importId: review.importId, plan: review.plan };
		setCapabilityInstallDialogAction("确认更新能力包", "更新");
		displayCapabilityInstallPlan(review.plan, review.package);
		capabilityInstallError.textContent = "";
		capabilityInstallDialog.showModal();
	} catch (error) {
		capabilityLoadMessage.textContent = error instanceof Error ? error.message : "能力包更新失败。";
	}
}

function openCapabilitySettings(packageId, packageName) {
	document.querySelector("#capability-settings-heading").textContent = `${packageName} · 设置`;
	capabilitySettingsStatus.textContent = "正在加载设置…";
	capabilitySettingsNonce = crypto.randomUUID();
	capabilitySettingsFrameReady = false;
	capabilitySettingsFrameLoaded = false;
	capabilitySettingsReadyNonce = undefined;
	capabilitySettingsReadyPort?.close();
	capabilitySettingsReadyPort = undefined;
	capabilitySettingsFrameLoadVersion = 0;
	capabilitySettingsBridgePort?.close();
	capabilitySettingsBridgePort = undefined;
	capabilitySettingsFrame.src = `/api/capability-packages/${encodeURIComponent(packageId)}/settings#bridge=${capabilitySettingsNonce}`;
	capabilitySettingsDialog.showModal();
}

closeCapabilitySettingsButton.addEventListener("click", () => capabilitySettingsDialog.close());
capabilitySettingsDialog.addEventListener("close", () => {
	capabilitySettingsNonce = undefined;
	capabilitySettingsFrameReady = false;
	capabilitySettingsReadyPort?.close();
	capabilitySettingsReadyPort = undefined;
	capabilitySettingsBridgePort?.close();
	capabilitySettingsBridgePort = undefined;
	capabilitySettingsFrame.src = "about:blank";
});
capabilitySettingsFrame.addEventListener("load", () => {
	const pendingNonce = capabilitySettingsReadyNonce;
	const pendingPort = capabilitySettingsReadyPort;
	capabilitySettingsBridgePort?.close();
	capabilitySettingsBridgePort = undefined;
	capabilitySettingsFrameReady = false;
	capabilitySettingsFrameLoadVersion++;
	capabilitySettingsFrameLoaded = true;
	if (pendingNonce && pendingPort && pendingNonce === capabilitySettingsNonce)
		connectCapabilitySettingsFrame(pendingNonce, capabilitySettingsFrameLoadVersion, pendingPort);
});
window.addEventListener("message", (event) => {
	if (event.source !== capabilitySettingsFrame.contentWindow || event.origin !== "null" || !isPlainObject(event.data)) return;
	if (event.data.nonce !== capabilitySettingsNonce) return;
	if (event.data.type === "pi-capability-settings:ready" && !capabilitySettingsFrameReady && event.ports[0]) {
		capabilitySettingsReadyNonce = event.data.nonce;
		capabilitySettingsReadyPort = event.ports[0];
		if (capabilitySettingsFrameLoaded)
			connectCapabilitySettingsFrame(event.data.nonce, capabilitySettingsFrameLoadVersion, event.ports[0]);
	}
});

function connectCapabilitySettingsFrame(nonce, loadVersion, port) {
	capabilitySettingsFrameReady = true;
	capabilitySettingsReadyNonce = undefined;
	capabilitySettingsReadyPort = undefined;
	capabilitySettingsBridgePort?.close();
	capabilitySettingsBridgePort = port;
	port.onmessage = (event) => {
		if (!isPlainObject(event.data) || event.data.nonce !== nonce) return;
		if (event.data.type === "pi-capability-settings:save" && isPlainObject(event.data.settings))
			void saveCapabilitySettings(nonce, event.data.settings, loadVersion, port);
	};
	void initializeCapabilitySettingsFrame(nonce, loadVersion, port);
}

async function initializeCapabilitySettingsFrame(nonce, loadVersion, port) {
	const packageId = capabilitySettingsFrame.src.match(/\/api\/capability-packages\/([^/]+)\/settings(?:#.*)?$/u)?.[1];
	if (!packageId || packageId === "about:blank") return;
	try {
		const settings = await readJson(await fetch(`/api/capability-packages/${packageId}/settings/data`, { headers: { Accept: "application/json" } }));
		if (nonce !== capabilitySettingsNonce || loadVersion !== capabilitySettingsFrameLoadVersion || port !== capabilitySettingsBridgePort) return;
		port.postMessage({ type: "pi-capability-settings:init", nonce, settings });
		capabilitySettingsStatus.textContent = "设置已加载。保存后会保留在此安装中。";
	} catch (error) {
		if (nonce !== capabilitySettingsNonce || loadVersion !== capabilitySettingsFrameLoadVersion || port !== capabilitySettingsBridgePort) return;
		capabilitySettingsStatus.textContent = error instanceof Error ? error.message : "无法加载能力包设置。";
	}
}

async function saveCapabilitySettings(nonce, settings, loadVersion, port) {
	const packageId = capabilitySettingsFrame.src.match(/\/api\/capability-packages\/([^/]+)\/settings(?:#.*)?$/u)?.[1];
	if (!packageId) return;
	capabilitySettingsStatus.textContent = "正在保存设置…";
	try {
		const response = await fetch(`/api/capability-packages/${packageId}/settings/data`, {
			method: "PUT",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify(settings),
		});
		await readJson(response);
		if (nonce !== capabilitySettingsNonce || loadVersion !== capabilitySettingsFrameLoadVersion || port !== capabilitySettingsBridgePort) return;
		capabilitySettingsStatus.textContent = "设置已保存。";
		port.postMessage({ type: "pi-capability-settings:saved", nonce });
	} catch (error) {
		if (nonce !== capabilitySettingsNonce || loadVersion !== capabilitySettingsFrameLoadVersion || port !== capabilitySettingsBridgePort) return;
		capabilitySettingsStatus.textContent = error instanceof Error ? error.message : "无法保存能力包设置。";
		port.postMessage({ type: "pi-capability-settings:error", nonce, message: capabilitySettingsStatus.textContent });
	}
}

async function reviewCapabilityPackage(packageId) {
	capabilityInstallError.textContent = "";
	try {
		const plan = await readJson(await fetch(`/api/capability-packages/${encodeURIComponent(packageId)}/plan`, { headers: { Accept: "application/json" } }));
		if (!plan.ok) throw new Error(plan.error);
		if (plan.packages.length === 0) throw new Error("该能力包已安装。");
		pendingCapabilityInstallation = { kind: "catalog", packageId, plan };
		setCapabilityInstallDialogAction("确认安装能力包", "安装");
		displayCapabilityInstallPlan(plan);
		capabilityInstallDialog.showModal();
	} catch (error) {
		capabilityLoadMessage.textContent = error instanceof Error ? error.message : "无法生成安装计划。";
	}
}

function displayCapabilityInstallPlan(plan, packageInfo) {
	capabilityInstallPlan.replaceChildren();
	if (packageInfo) {
		const source = packageInfo.source?.url ?? packageInfo.source?.repositoryUrl ??
			(packageInfo.source?.kind === "upload" ? "本地 ZIP 上传" : packageInfo.source?.kind);
		if (source) capabilityInstallPlan.append(createCapabilityText("p", `来源：${source}`));
		if (packageInfo.publisher) capabilityInstallPlan.append(createCapabilityText("p", `发布者：${packageInfo.publisher}`));
		if (packageInfo.version) capabilityInstallPlan.append(createCapabilityText("p", `目标版本：${packageInfo.version}`));
		if (packageInfo.source?.commit) capabilityInstallPlan.append(createCapabilityText("p", `GitHub 提交：${packageInfo.source.commit}`));
		for (const step of packageInfo.installSteps ?? []) capabilityInstallPlan.append(createCapabilityText("p", `安装步骤：${formatCapabilityInstallStep(step)}`));
		for (const step of packageInfo.verificationSteps ?? []) capabilityInstallPlan.append(createCapabilityText("p", `验证步骤：${formatCapabilityVerificationStep(step)}`));
		for (const permission of packageInfo.requiredPermissions ?? []) capabilityInstallPlan.append(createCapabilityText("p", `所需权限：${permission}`));
	}
	for (const item of plan.packages) {
		const section = document.createElement("section");
		section.className = "capability-plan-package";
		section.append(createCapabilityText("h3", `${item.name} · ${item.version}`), createCapabilityText("p", `ID：${item.id} · 发布者：${item.publisher}`));
		if (item.source?.url) section.append(createCapabilityText("p", `来源：${item.source.url}`));
		if (item.source?.commit) section.append(createCapabilityText("p", `GitHub 提交：${item.source.commit}`));
		if (item.dependencies.length > 0) section.append(createCapabilityText("p", `依赖：${item.dependencies.map((dependency) => `${dependency.id}@${dependency.version}`).join("、")}`));
		if (item.operations.length > 0) {
			const list = document.createElement("ul");
			for (const operation of item.operations) {
				const label = operation.permission === "allow" ? "允许" : operation.permission === "ask" ? "需确认" : "禁止";
				list.append(createCapabilityText("li", `${operation.capabilityId}/${operation.name}：${operation.description}（${label}）`));
			}
			section.append(list);
		}
		for (const step of item.installSteps ?? []) section.append(createCapabilityText("p", `安装步骤：${formatCapabilityInstallStep(step)}`));
		for (const step of item.verificationSteps ?? []) section.append(createCapabilityText("p", `验证步骤：${formatCapabilityVerificationStep(step)}`));
		for (const permission of item.requiredPermissions ?? []) section.append(createCapabilityText("p", `所需权限：${permission}`));
		capabilityInstallPlan.append(section);
	}
}

function setCapabilityInstallDialogAction(heading, action) {
	document.querySelector("#capability-install-heading").textContent = heading;
	document.querySelector("#confirm-capability-install").textContent = action;
}

function formatCapabilityInstallStep(step) {
	if (step.kind === "register-skill") return `将 ${step.file} 注册为能力 ${step.capabilityId} 的 Skill`;
	return "未支持的安装步骤";
}

function formatCapabilityVerificationStep(step) {
	if (step.kind === "mcp-tool") return `检查 MCP 服务 ${step.serverId} 是否提供工具 ${step.toolName}`;
	return "未支持的验证步骤";
}

async function installCapabilityPackage() {
	if (!pendingCapabilityInstallation) return;
	const pending = pendingCapabilityInstallation;
	const button = document.querySelector("#confirm-capability-install");
	button.disabled = true;
	capabilityInstallError.textContent = "";
	try {
		const endpoint = pending.kind === "import"
			? `/api/capability-package-imports/${encodeURIComponent(pending.importId)}/install`
			: pending.kind === "update"
				? `/api/capability-packages/${encodeURIComponent(pending.packageId)}/update`
				: `/api/capability-packages/${encodeURIComponent(pending.packageId)}`;
		await readJson(await fetch(endpoint, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				...(pending.kind === "update" ? { importId: pending.importId } : {}),
				approvedPlan: pending.plan.packages.map(({ id, version }) => ({ id, version })),
				planFingerprint: pending.plan.fingerprint,
			}),
		}));
		capabilityInstallDialog.close();
		pendingCapabilityInstallation = undefined;
		await loadCapabilityPackages();
	} catch (error) {
		capabilityInstallError.textContent = error instanceof Error ? error.message : "安装失败。";
		if (capabilityInstallError.textContent.includes("plan changed")) {
			if (pending.kind === "catalog") {
				capabilityInstallDialog.close();
				pendingCapabilityInstallation = undefined;
				await reviewCapabilityPackage(pending.packageId);
			} else if (pending.kind === "update") {
				capabilityInstallError.textContent = "更新计划已变化。请取消后重新检查更新，再确认新计划。";
			} else {
				capabilityInstallError.textContent = "安装计划已变化。请取消后重新检查来源，再确认新计划。";
			}
		}
	} finally {
		button.disabled = false;
	}
}

async function removeCapabilityPackage(packageId) {
	capabilityLoadMessage.textContent = "";
	try {
		const result = await readJson(await fetch(`/api/capability-packages/${encodeURIComponent(packageId)}`, { method: "DELETE" }));
		if (!result.removed) capabilityLoadMessage.textContent = `仍有已安装 package 使用这些共享能力：${result.retainedCapabilityIds.join(", ")}`;
		if (result.removed && packageId === "personal-agent/public-web-search") setSearchEnabled(false);
		await loadCapabilityPackages();
	} catch (error) {
		capabilityLoadMessage.textContent = error instanceof Error ? error.message : "无法移除该能力包。";
	}
}

function createCapabilityText(tag, content) {
	const element = document.createElement(tag);
	element.textContent = content;
	return element;
}

function createCapabilityButton(label, action) {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "plugin-enable";
	button.textContent = label;
	button.addEventListener("click", action);
	return button;
}

function setCredentialStatus(selector, configured) {
	const element = document.querySelector(selector);
	element.textContent = configured ? "已配置" : "尚未配置";
	element.classList.toggle("is-ready", configured);
	element.classList.toggle("is-missing", !configured);
}

proactiveForm.addEventListener("submit", (event) => {
	event.preventDefault();
	if (!proactiveForm.reportValidity()) return;
	const request = proactiveRequestInput.value.trim();
	if (!request) return proactiveRequestInput.focus();
	const monitoring = proactiveScheduleKind.value === "monitoring";
	const runAt = new Date(proactiveRunAtInput.value);
	if (!monitoring && (!Number.isFinite(runAt.getTime()) || runAt.getTime() <= Date.now())) {
		proactiveRunAtInput.setCustomValidity("请选择未来的执行时间。");
		proactiveRunAtInput.reportValidity();
		return;
	}
	proactiveRunAtInput.setCustomValidity("");
	proactiveFormMessage.textContent = "";
	const cadence = proactiveScheduleKind.value === "recurring"
		? { unit: proactiveCadenceUnit.value, interval: Number(proactiveCadenceInterval.value) }
		: undefined;
	const submission = {
		requestId: crypto.randomUUID(),
		request,
		quietPeriodMs: Number(proactiveQuietPeriodInput.value) * 60_000,
		kind: monitoring ? "monitoring" : "scheduled",
		...(!monitoring ? { runAt: runAt.toISOString() } : {}),
		...(cadence ? { cadence, timeZone: localTimeZone() } : {}),
	};
	if (!persistPendingProactiveSubmission(submission)) return;
	pendingProactiveSubmission = submission;
	void sendProactiveSubmission();
});

document.querySelector("#proactive-active-tab").addEventListener("click", () => navigateProactive("home"));
document.querySelector("#proactive-history-tab").addEventListener("click", () => navigateProactive("history"));
document.querySelector("#proactive-open-create").addEventListener("click", () => navigateProactive("create"));
proactiveCreateDialog.addEventListener("click", (event) => { if (event.target === proactiveCreateDialog) proactiveCreateDialog.close(); });
proactiveCreateDialog.addEventListener("close", () => { if (proactiveScreen === "create") navigateProactive("home"); });
proactiveEditScheduleKind.addEventListener("change", setProactiveEditCadenceVisibility);
document.querySelector("#proactive-task-editor-close").addEventListener("click", () => proactiveTaskEditor.close());
document.querySelector("#proactive-task-editor-cancel").addEventListener("click", () => proactiveTaskEditor.close());
document.querySelector("#proactive-task-open-chat").addEventListener("click", () => {
	const task = proactiveTasks.find((item) => item.id === selectedProactiveEditorTaskId);
	if (!task) return;
	proactiveTaskEditor.close();
	navigateProactive("detail", task.id);
});
proactiveTaskEditorForm.addEventListener("submit", async (event) => {
	event.preventDefault();
	if (!proactiveTaskEditorForm.reportValidity()) return;
	const task = proactiveTasks.find((item) => item.id === selectedProactiveEditorTaskId);
	if (!task) {
		proactiveTaskEditorMessage.textContent = "任务已不存在，请刷新任务列表。";
		return;
	}
	const request = proactiveEditRequest.value.trim();
	if (!request) return proactiveEditRequest.focus();
	const settings = selectedProactiveEditorSettings ?? task;
	const input = {
		request,
		quietPeriodMs: Number(proactiveEditQuietPeriod.value) * 60_000,
		...(task.kind !== "monitoring" ? {
			runAt: new Date(proactiveEditRunAt.value).toISOString(),
			cadence: proactiveEditScheduleKind.value === "recurring"
				? { interval: Number(proactiveEditCadenceInterval.value), unit: proactiveEditCadenceUnit.value }
				: null,
			timeZone: settings.timeZone ?? localTimeZone(),
		} : {}),
	};
	const saveButton = document.querySelector("#proactive-task-editor-save");
	saveButton.disabled = true;
	proactiveTaskEditorMessage.textContent = "正在保存任务设置…";
	try {
		const updated = await readJson(await fetch(`/api/proactive-tasks/${encodeURIComponent(task.id)}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify(input),
		}));
		if (!isProactiveTask(updated)) throw new Error("服务未返回更新后的任务设置。");
		updateProactiveTask(updated);
		proactiveTaskEditor.close();
		selectedProactiveEditorSettings = undefined;
		void loadProactiveHistoryEntries();
	} catch (error) {
		proactiveTaskEditorMessage.textContent = error instanceof Error ? error.message : "无法保存任务设置。";
	} finally {
		saveButton.disabled = false;
	}
});

proactiveScheduleKind.addEventListener("change", () => setProactiveFormDisabled(pendingProactiveSubmission !== undefined));
proactiveRunAtInput.addEventListener("input", () => proactiveRunAtInput.setCustomValidity(""));

function updateJumpToBottomButton(scroll, button) {
	button.hidden = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 48;
}

function containConversationWheel(scroll, event) {
	if (event.ctrlKey || event.deltaY === 0) return;
	const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientHeight : 1;
	const maximum = scroll.scrollHeight - scroll.clientHeight;
	event.preventDefault();
	scroll.scrollTo({ top: Math.max(0, Math.min(maximum, scroll.scrollTop + event.deltaY * multiplier)), behavior: "instant" });
}

function updateConversationScrollInsets() {
	conversationScroll.style.setProperty("--conversation-bottom-inset", `${taskComposerDock.offsetHeight + 24}px`);
	workerContextContent.style.setProperty("--worker-context-bottom-inset", `${workerContextComposerDock.offsetHeight + 24}px`);
}

const scrollInsetObserver = new ResizeObserver(updateConversationScrollInsets);
scrollInsetObserver.observe(taskComposerDock);
scrollInsetObserver.observe(workerContextComposerDock);
updateConversationScrollInsets();

conversationScroll.addEventListener("wheel", (event) => containConversationWheel(conversationScroll, event), { passive: false });
workerContextContent.addEventListener("wheel", (event) => containConversationWheel(workerContextContent, event), { passive: false });
conversationScroll.addEventListener("scroll", () => {
	conversationScrollRevision++;
	updateJumpToBottomButton(conversationScroll, jumpToConversationBottom);
}, { passive: true });
workerContextContent.addEventListener("scroll", () => updateJumpToBottomButton(workerContextContent, jumpToWorkerBottom), { passive: true });
jumpToConversationBottom.addEventListener("click", () => {
	conversationScroll.scrollTo({ top: conversationScroll.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
});
jumpToWorkerBottom.addEventListener("click", () => {
	workerContextContent.scrollTo({ top: workerContextContent.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
});

taskForm.addEventListener("submit", async (event) => {
	event.preventDefault();
	const request = requestInput.value.trim();
	if (!request) return requestInput.focus();
	formMessage.textContent = "";
	const createConversation = selectedConversationId === null;
	if (createConversation) {
		selectedConversationId = `main-conversation-${crypto.randomUUID()}`;
		coordinatorOverview = { conversationId: selectedConversationId, title: "新对话", messages: [], tasks: [], summary: "" };
		coordinatorOverviewLoaded = true;
		conversationSelectionInitialized = true;
		conversationNavigationVersion++;
		updateUrlState("push");
		const entry = { conversationId: selectedConversationId, title: "新对话", recency: new Date().toISOString() };
		mainConversationEntries.push(entry);
		allConversationEntries.push(entry);
		renderHistory();
		renderConversation();
	}
	const submission = {
		requestId: crypto.randomUUID(),
		request,
		mode: searchEnabled ? "research" : "chat",
		...(selectedConversationId ? { conversationId: selectedConversationId } : {}),
		...(createConversation ? { createConversation: true } : {}),
	};
	pendingSubmissionShouldFollowNavigation = true;
	if (!persistPendingSubmission(submission)) return;
	pendingSubmission = submission;
	pendingSubmissionNavigationVersion = conversationNavigationVersion;
	updateCharacterCount();
	void sendPendingSubmission();
});

workerTaskForm.addEventListener("submit", (event) => {
	event.preventDefault();
	const request = workerRequestInput.value.trim();
	if (!request) return workerRequestInput.focus();
	const task = tasks.find((item) => item.id === selectedWorkerContextTaskId);
	if (!task) return;
	workerFormMessage.textContent = "";
	const submission = { requestId: crypto.randomUUID(), request, mode: searchEnabled ? "research" : "chat", conversationId: task.conversationId };
	pendingSubmissionShouldFollowNavigation = false;
	if (!persistPendingSubmission(submission)) {
		pendingSubmissionShouldFollowNavigation = true;
		return;
	}
	pendingSubmission = submission;
	pendingSubmissionNavigationVersion = conversationNavigationVersion;
	updateCharacterCount();
	void sendPendingSubmission();
});

requestInput.addEventListener("input", updateCharacterCount);
requestInput.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		if (requestInput.value.trim()) taskForm.requestSubmit();
	}
});
workerRequestInput.addEventListener("input", updateWorkerComposerState);
workerRequestInput.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		if (workerRequestInput.value.trim()) workerTaskForm.requestSubmit();
	}
});
document.querySelector("#new-chat").addEventListener("click", () => newConversation());
document.querySelector(".brand").addEventListener("click", (event) => {
	event.preventDefault();
	openConversation("coordinator-overview");
});
renameConversationForm.addEventListener("submit", (event) => {
	event.preventDefault();
	void saveConversationTitle();
});
cancelConversationTitleButton.addEventListener("click", () => renameConversationDialog.close());
document.querySelector("#refresh-tasks").addEventListener("click", loadTasks);
taskTreeWorkers.addEventListener("click", () => setTaskTreeView("workers"));
taskTreeFlat.addEventListener("click", () => setTaskTreeView("flat"));
workerMenuTrigger.addEventListener("click", () => {
	workerMenuPopup.hidden = !workerMenuPopup.hidden;
	workerMenuTrigger.setAttribute("aria-expanded", String(!workerMenuPopup.hidden));
});
workerMenuPopup.addEventListener("click", (event) => {
	const button = event.target.closest("[data-worker-context-task-id]");
	if (button) openWorkerContext(button.dataset.workerContextTaskId);
});
workerContextContent.addEventListener("click", (event) => {
	const button = event.target.closest("[data-worker-context-task-id]");
	if (button) openWorkerContext(button.dataset.workerContextTaskId);
});
document.querySelector("#close-worker-context").addEventListener("click", () => {
	closeWorkerContext();
});
document.querySelector("#open-worker-conversation").addEventListener("click", () => {
	const task = tasks.find((item) => item.id === selectedWorkerContextTaskId);
	if (task) openConversation(task.conversationId);
});
document.addEventListener("click", (event) => {
	if (!event.target.closest(".worker-menu-anchor")) {
		workerMenuPopup.hidden = true;
		workerMenuTrigger.setAttribute("aria-expanded", "false");
	}
});
document.addEventListener("keydown", (event) => {
	if (event.key !== "Escape") return;
	if (!workerMenuPopup.hidden) {
		workerMenuPopup.hidden = true;
		workerMenuTrigger.setAttribute("aria-expanded", "false");
		workerMenuTrigger.focus();
	} else if (!workerContextPanel.hidden) {
		closeWorkerContext();
		workerMenuTrigger.focus();
	}
});
document.querySelector("#edit-model-settings").addEventListener("click", () => void openConnectionSettingsDialog("model"));
document.querySelector("#edit-permission-model-settings").addEventListener("click", () => void openConnectionSettingsDialog("classifier"));
document.querySelector("#edit-search-settings").addEventListener("click", () => void openConnectionSettingsDialog("search"));
document.querySelector("#cancel-model-settings").addEventListener("click", () => document.querySelector("#model-settings-dialog").close());
document.querySelector("#model-settings-form").addEventListener("submit", saveConnectionSettings);
document.querySelector("#open-account-delete").addEventListener("click", () => {
	accountDeleteSubmitting = false;
	accountDeleteConfirmationInput.value = "";
	accountDeleteConfirmationInput.disabled = false;
	accountDeleteSubmitButton.disabled = true;
	document.querySelector("#cancel-account-delete").disabled = false;
	accountDeleteError.textContent = "";
	accountDeleteDialog.showModal();
	accountDeleteConfirmationInput.focus();
});
document.querySelector("#cancel-account-delete").addEventListener("click", () => accountDeleteDialog.close());
accountDeleteDialog.addEventListener("cancel", (event) => {
	if (accountDeleteSubmitting) event.preventDefault();
});
accountDeleteConfirmationInput.addEventListener("input", () => {
	accountDeleteSubmitButton.disabled = accountDeleteConfirmationInput.value.trim() !== "注销账户";
	accountDeleteError.textContent = "";
});
document.querySelector("#account-delete-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	if (accountDeleteConfirmationInput.value.trim() !== "注销账户") return;
	accountDeleteSubmitting = true;
	accountDeleteSubmitButton.disabled = true;
	accountDeleteConfirmationInput.disabled = true;
	document.querySelector("#cancel-account-delete").disabled = true;
	accountDeleteSubmitButton.textContent = "正在删除…";
	accountDeleteError.textContent = "";
	try {
		await readJson(await fetch("/api/account", {
			method: "DELETE",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ confirmation: accountDeleteConfirmationInput.value.trim() }),
		}));
		localStorage.clear();
		sessionStorage.clear();
		location.replace("/?conversation=coordinator-overview");
	} catch (error) {
		accountDeleteSubmitting = false;
		accountDeleteConfirmationInput.disabled = false;
		document.querySelector("#cancel-account-delete").disabled = false;
		accountDeleteError.textContent = error instanceof Error ? error.message : "注销账户失败，请重试。";
		accountDeleteSubmitButton.textContent = "永久注销账户";
		accountDeleteSubmitButton.disabled = accountDeleteConfirmationInput.value.trim() !== "注销账户";
	}
});
document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => {
	if (button.dataset.view === "proactive") navigateProactive("home");
	else showView(button.dataset.view);
	if (button.dataset.view === "settings" || button.dataset.view === "plugins") void loadConfiguration();
	if (button.dataset.view === "plugins") void loadCapabilityPackages();
}));
document.querySelector("#add-capability-package").addEventListener("click", () => void openCapabilityImportDialog());
document.querySelector("#cancel-capability-import").addEventListener("click", () => capabilityImportDialog.close());
capabilityImportDialog.addEventListener("click", (event) => { if (event.target === capabilityImportDialog) capabilityImportDialog.close(); });
document.querySelector("#capability-import-local-tab").addEventListener("click", () => showCapabilityImportMode("local"));
document.querySelector("#capability-import-market-tab").addEventListener("click", () => showCapabilityImportMode("market"));
capabilityPackageZip.addEventListener("change", () => {
	preflightCapabilityUploadButton.disabled = capabilityPackageZip.files.length === 0;
	capabilityImportMessage.textContent = "";
});
preflightCapabilityUploadButton.addEventListener("click", () => {
	const localMode = document.querySelector("#capability-import-local-tab").getAttribute("aria-selected") === "true";
	if (localMode) void preflightLocalCapabilityPackage();
	else {
		const repositoryUrl = document.querySelector("#capability-github-url").value.trim();
		if (repositoryUrl) void preflightGitHubPackage(repositoryUrl);
	}
});
document.querySelector("#capability-github-url").addEventListener("input", () => {
	const localMode = document.querySelector("#capability-import-local-tab").getAttribute("aria-selected") === "true";
	if (!localMode) preflightCapabilityUploadButton.disabled = document.querySelector("#capability-github-url").value.trim().length === 0;
});
capabilityMarketSelect.addEventListener("change", () => renderCapabilityMarketPackages(capabilityMarketSelect.value));
document.querySelector("#capability-github-import-form").addEventListener("submit", (event) => {
	event.preventDefault();
	const repositoryUrl = document.querySelector("#capability-github-url").value.trim();
	if (repositoryUrl) void preflightGitHubPackage(repositoryUrl);
});
capabilityInstallForm.addEventListener("submit", (event) => {
	event.preventDefault();
	void installCapabilityPackage();
});
document.querySelector("#cancel-capability-install").addEventListener("click", () => {
	capabilityInstallDialog.close();
	pendingCapabilityInstallation = undefined;
});
document.querySelectorAll("[data-proactive-screen]").forEach((button) => button.addEventListener("click", () => {
	if (button.dataset.proactiveScreen === "home") navigateProactive("home");
}));
conversationContent.addEventListener("click", (event) => {
	const button = event.target.closest("[data-prompt]");
	if (!button) return;
	if (button.dataset.plugin === "research") setSearchEnabled(true);
	requestInput.value = button.dataset.prompt;
	updateCharacterCount();
	requestInput.focus();
});
document.querySelector("#plugin-picker").addEventListener("click", () => {
	const menu = document.querySelector("#plugin-menu");
	menu.hidden = !menu.hidden;
	document.querySelector("#plugin-picker").setAttribute("aria-expanded", String(!menu.hidden));
});
document.querySelector("#plugin-menu-search").addEventListener("click", () => {
	setSearchEnabled(!searchEnabled);
	document.querySelector("#plugin-menu").hidden = true;
	document.querySelector("#plugin-picker").setAttribute("aria-expanded", "false");
});
workerPluginPicker.addEventListener("click", () => {
	workerPluginMenu.hidden = !workerPluginMenu.hidden;
	workerPluginPicker.setAttribute("aria-expanded", String(!workerPluginMenu.hidden));
});
document.querySelector("#worker-plugin-menu-search").addEventListener("click", () => {
	setSearchEnabled(!searchEnabled);
	workerPluginMenu.hidden = true;
	workerPluginPicker.setAttribute("aria-expanded", "false");
});
document.querySelector("#permission-mode-trigger").addEventListener("click", () => {
	const menu = document.querySelector("#composer-permission-menu");
	menu.hidden = !menu.hidden;
	document.querySelector("#permission-mode-trigger").setAttribute("aria-expanded", String(!menu.hidden));
});
workerPermissionModeTrigger.addEventListener("click", () => {
	workerPermissionModeMenu.hidden = !workerPermissionModeMenu.hidden;
	workerPermissionModeTrigger.setAttribute("aria-expanded", String(!workerPermissionModeMenu.hidden));
});
document.querySelectorAll("[data-permission-mode]").forEach((option) => option.addEventListener("click", () => {
	void chooseComposerPermissionMode(option.dataset.permissionMode);
}));
document.querySelector("#mobile-menu").addEventListener("click", () => {
	document.querySelector(".sidebar").classList.add("is-open");
	document.querySelector("#sidebar-scrim").hidden = false;
});
document.querySelector("#proactive-mobile-menu").addEventListener("click", () => {
	document.querySelector(".sidebar").classList.add("is-open");
	document.querySelector("#sidebar-scrim").hidden = false;
});
document.querySelector("#sidebar-scrim").addEventListener("click", () => {
	document.querySelector(".sidebar").classList.remove("is-open");
	document.querySelector("#sidebar-scrim").hidden = true;
});
function closeProactiveMenu(trigger) {
	trigger.setAttribute("aria-expanded", "false");
	const popupId = trigger.getAttribute("aria-controls");
	if (popupId) document.getElementById(popupId)?.setAttribute("hidden", "");
	const historyItem = trigger.closest(".history-item-row")?.querySelector(".history-item");
	if (historyItem) historyItem.classList.remove("is-menu-open");
	if (!document.querySelector(".history-item-menu .proactive-task-menu-trigger[aria-expanded='true']"))
		taskList.classList.remove("has-open-conversation-menu");
}
document.addEventListener("click", (event) => {
	if (!event.target.closest(".composer-tools")) {
		for (const [menu, trigger] of [[document.querySelector("#plugin-menu"), document.querySelector("#plugin-picker")], [workerPluginMenu, workerPluginPicker]]) {
			menu.hidden = true;
			trigger.setAttribute("aria-expanded", "false");
		}
	}
	if (!event.target.closest(".permission-mode-menu") && [...document.querySelectorAll("#composer-permission-menu, #worker-composer-permission-menu")].some((menu) => !menu.hidden)) closeComposerPermissionMenu();
	if (!event.target.closest(".proactive-task-menu")) {
		for (const trigger of document.querySelectorAll(".proactive-task-menu-trigger[aria-expanded='true']")) {
			closeProactiveMenu(trigger);
		}
	}
});
window.addEventListener("popstate", () => {
	conversationNavigationVersion++;
	const query = new URLSearchParams(location.search);
	conversationSelectionInitialized = true;
	const nextView = query.get("view");
	activeView = nextView === "settings" || nextView === "plugins" || nextView === "proactive" || nextView === "memories" ? nextView : nextView === "capabilities" ? "plugins" : "chat";
	selectedConversationId = query.get("conversation") ?? (activeView === "chat" && !query.has("task") ? "coordinator-overview" : null);
	const task = query.get("proactiveTask");
	proactiveScreen = task === "create" ? "create" : task === "history" ? "history" : task ? "detail" : "home";
	selectedProactiveTaskId = proactiveScreen === "detail" ? task : undefined;
	renderProactiveTasks();
	showView(activeView, "restore");
	if (nextView === "capabilities") updateUrlState("replace");
	if (activeView === "settings" || activeView === "plugins") void loadConfiguration();
	if (activeView === "plugins") void loadCapabilityPackages();
	if (activeView === "memories") void loadMemories();
	if (selectedConversationId) {
		renderConversation();
		renderHistory();
		connectConversationStream(selectedConversationId);
	} else {
		eventStream?.close();
		eventStream = undefined;
		streamedConversationId = undefined;
		clearInterval(pollTimer);
		renderConversation();
	}
});
window.addEventListener("beforeunload", () => {
	eventStream?.close();
	workerContextEventStream?.close();
});
window.addEventListener("online", () => {
	clearTimeout(pendingRetryTimer);
	pendingRetryTimer = undefined;
	void sendPendingSubmission();
	clearTimeout(pendingProactiveRetryTimer);
	pendingProactiveRetryTimer = undefined;
	void sendProactiveSubmission();
	void loadTasks();
	void loadProactiveTasks();
});
document.addEventListener("visibilitychange", () => {
	if (document.visibilityState === "visible") {
		void loadTasks();
		void loadProactiveTasks();
	}
});
window.addEventListener("keydown", (event) => {
	if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
		event.preventDefault();
		newConversation();
	}
	if (event.key === "Escape" && (!document.querySelector("#plugin-menu").hidden || !workerPluginMenu.hidden)) {
		document.querySelector("#plugin-menu").hidden = true;
		document.querySelector("#plugin-picker").setAttribute("aria-expanded", "false");
		workerPluginMenu.hidden = true;
		workerPluginPicker.setAttribute("aria-expanded", "false");
	}
	if (event.key === "Escape" && (!document.querySelector("#composer-permission-menu").hidden || !workerPermissionModeMenu.hidden)) {
		const trigger = workerPermissionModeMenu.hidden ? document.querySelector("#permission-mode-trigger") : workerPermissionModeTrigger;
		closeComposerPermissionMenu();
		trigger.focus();
	}
	if (event.key === "Escape") {
		const trigger = document.querySelector(".proactive-task-menu-trigger[aria-expanded='true']");
		if (trigger) {
			closeProactiveMenu(trigger);
			trigger.focus();
		}
	}
});

setSearchEnabled(searchEnabled);
setProactiveRunAtMinimum();
updateCharacterCount();
updateUrlState("replace");
renderProactiveTasks();
showView(activeView, "restore");
void loadTasks();
void loadProactiveTasks();
void loadProactiveHistoryEntries();
connectProactiveTaskStream();
void loadApprovals();
setInterval(() => void loadApprovals(), 2000);
if (pendingSubmission !== undefined) {
	formMessage.textContent = "正在恢复待发送消息…";
	void sendPendingSubmission();
}
if (pendingProactiveSubmission !== undefined) void sendProactiveSubmission();
void loadConfiguration();
if (activeView === "plugins") void loadCapabilityPackages();

async function loadMemoryProposals() {
	try {
		const response = await fetch("/api/memory-proposals", { headers: { Accept: "application/json" } });
		if (!response.ok) return;
		pendingMemoryProposals = await response.json();
		const proposal = pendingMemoryProposals[0];
		memoryProposalCard.hidden = !proposal;
		if (!proposal) return;
		const content = typeof proposal.content === "string" ? proposal.content.trim() : "";
		const isChange = Boolean(proposal.existingContent);
		document.querySelector("#memory-proposal-title").textContent = isChange ? "拟议的记忆变更" : `准备记录到「${proposal.category}」`;
		document.querySelector("#memory-proposal-content").textContent = content || "没有生成可确认的记忆内容，暂时无法保存。";
		document.querySelector("#memory-proposal-source").textContent = proposal.existingContent
			? `现有记忆：${proposal.existingContent} · 建议来源：${proposal.source}`
			: `原话依据：${proposal.source}`;
		memoryProposalCard.dataset.proposalId = proposal.id;
		document.querySelector("#save-memory-proposal").disabled = !content;
		document.querySelector("#memory-proposal-clarification-label").hidden = isChange;
		document.querySelector("#memory-proposal-clarification").hidden = isChange;
	} catch {}
}

async function decideMemoryProposal(decision) {
	const id = memoryProposalCard.dataset.proposalId;
	if (!id) return;
	const clarification = document.querySelector("#memory-proposal-clarification").value;
	const response = await fetch(`/api/memory-proposals/${encodeURIComponent(id)}`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ decision, clarification }),
	});
	if (!response.ok) return;
	document.querySelector("#memory-proposal-clarification").value = "";
	await loadMemoryProposals();
	await loadMemories();
}

function appendExistingMemoryCategories(select) {
	for (const category of [...new Set(loadedMemories.map((memory) => memory.category))].sort()) {
		if ([...select.options].some((option) => option.value === category)) continue;
		const option = document.createElement("option");
		option.value = category;
		option.textContent = category;
		select.append(option);
	}
}

function memoryCategoryLabel(category) {
	return builtInMemoryCategories.find((item) => item.category === category)?.label ?? category;
}

function appendMemoryCategoryOptions(select, selectedCategory) {
	for (const option of document.querySelectorAll("#new-memory-form select[name='category'] option")) {
		const copy = document.createElement("option");
		copy.value = option.value;
		copy.textContent = option.textContent;
		select.append(copy);
	}
	appendExistingMemoryCategories(select);
	if (![...select.options].some((option) => option.value === selectedCategory)) {
		const option = document.createElement("option");
		option.value = selectedCategory;
		option.textContent = selectedCategory;
		select.append(option);
	}
	select.value = selectedCategory;
}

async function loadMemories() {
	const response = await fetch("/api/memories", { headers: { Accept: "application/json" } });
	if (!response.ok) return;
const memories = await response.json();
	loadedMemories = memories;
	memoryList.replaceChildren();
	memoryCategories.replaceChildren();
	const newMemoryCategory = document.querySelector("#new-memory-form select[name='category']");
	appendExistingMemoryCategories(newMemoryCategory);
	const existingCategories = [...new Set(memories.map((memory) => memory.category))].sort();
	const categoryNames = [...builtInMemoryCategories.map((item) => item.category), ...existingCategories.filter((category) => !builtInMemoryCategories.some((item) => item.category === category))];
	for (const [label, category] of [["全部", "all"], ...categoryNames.map((category) => [memoryCategoryLabel(category), category])]) {
		const button = document.createElement("button");
		button.type = "button";
		button.textContent = label;
		button.classList.toggle("is-active", selectedMemoryCategory === category);
		button.addEventListener("click", () => {
			selectedMemoryCategory = category;
			for (const categoryButton of memoryCategories.querySelectorAll("button")) categoryButton.classList.toggle("is-active", categoryButton === button);
			renderMemoryTimeline();
		});
		memoryCategories.append(button);
	}
	if (memories.length === 0 && selectedMemoryCategory === "all") {
		const empty = document.createElement("p");
		empty.textContent = "还没有长期记忆。需要记录时，可以在对话中确认建议，也可以手动添加。";
		memoryList.append(empty);
		return;
	}
	renderMemoryTimeline();
}

function renderMemoryTimeline() {
	memoryList.replaceChildren();
	const memories = loadedMemories.filter((memory) => selectedMemoryCategory === "all" || memory.category === selectedMemoryCategory).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
	if (memories.length === 0) {
		const empty = document.createElement("p");
		empty.textContent = "这个分类下还没有记忆。";
		memoryList.append(empty);
		return;
	}
	let lastDay = "";
	for (const memory of memories) {
		const day = memory.createdAt.slice(0, 10);
		if (day !== lastDay) { const heading = document.createElement("h2"); heading.className = "memory-day-heading"; heading.textContent = day; memoryList.append(heading); lastDay = day; }
		const entry = document.createElement("article");
		entry.className = "memory-entry";
		const heading = document.createElement("h3");
		heading.textContent = memory.id;
		const category = document.createElement("p");
		category.className = "memory-category";
		category.textContent = memory.category;
		const content = document.createElement("textarea");
		content.rows = 3;
		content.maxLength = 4000;
		content.value = memory.content;
		const actions = document.createElement("div");
		actions.className = "memory-entry-actions";
		for (const [label, action] of [["删除", "delete"], ["保存修改", "save"]]) {
			const button = document.createElement("button");
			button.type = "button";
			button.textContent = label;
			button.dataset.memoryAction = action;
			button.dataset.memoryId = memory.id;
			actions.append(button);
		}
		const categoryInput = document.createElement("select"); categoryInput.setAttribute("aria-label", "分类"); appendMemoryCategoryOptions(categoryInput, memory.category);
		const dateInput = document.createElement("input"); dateInput.type = "date"; dateInput.value = day; dateInput.setAttribute("aria-label", "写入日期");
		const markdown = document.createElement("textarea"); markdown.rows = 6; markdown.value = memory.markdown; markdown.className = "memory-markdown-editor"; markdown.setAttribute("aria-label", "Markdown 源文件");
		const sourceDetails = document.createElement("details"); sourceDetails.className = "memory-source-details"; const sourceSummary = document.createElement("summary"); sourceSummary.textContent = `编辑 Markdown · ${memory.path}`; sourceDetails.append(sourceSummary, markdown);
		entry.append(heading, category, categoryInput, dateInput, content, sourceDetails, actions);
		memoryList.append(entry);
	}
}

async function editMemory(id, input) {
	const response = await fetch(`/api/memories/${encodeURIComponent(id)}`, {
		method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
	});
	if (response.ok) await loadMemories();
}

async function deleteMemory(id) {
	const response = await fetch(`/api/memories/${encodeURIComponent(id)}`, { method: "DELETE" });
	if (response.ok) await loadMemories();
}

document.querySelector("#save-memory-proposal").addEventListener("click", () => void decideMemoryProposal("save"));
document.querySelector("#reject-memory-proposal").addEventListener("click", () => void decideMemoryProposal("reject"));
memoryList.addEventListener("click", (event) => {
	const button = event.target.closest("button[data-memory-action]");
	if (!button) return;
	const entry = button.closest(".memory-entry");
	const id = button.dataset.memoryId;
	if (button.dataset.memoryAction === "delete" && window.confirm("删除这条长期记忆？此操作不可撤销。")) void deleteMemory(id);
	if (button.dataset.memoryAction === "save") {
		const markdown = entry.querySelector(".memory-markdown-editor");
		const input = entry.querySelector("input[type='date']");
		const body = entry.querySelector("textarea:not(.memory-markdown-editor)");
		void editMemory(id, { category: entry.querySelector("select[aria-label='分类']").value, createdAt: `${input.value}T12:00:00.000Z`, ...(entry.querySelector(".memory-source-details").open ? { markdown: markdown.value } : { content: body.value }) });
	}
});
for (const button of document.querySelectorAll('[data-view="memories"]')) button.addEventListener("click", () => void loadMemories());
document.querySelector("#new-memory").addEventListener("click", () => { const form = document.querySelector("#new-memory-form"); form.elements.createdAt.value = new Date().toISOString().slice(0, 10); form.elements.category.value = selectedMemoryCategory !== "all" ? selectedMemoryCategory : "preferences"; memoryCreateDialog.showModal(); form.elements.category.focus(); });
document.querySelector("#dismiss-new-memory").addEventListener("click", () => memoryCreateDialog.close());
memoryCreateDialog.addEventListener("click", (event) => { if (event.target === memoryCreateDialog) memoryCreateDialog.close(); });
document.querySelector("#new-memory-form").addEventListener("submit", async (event) => {
	event.preventDefault(); const form = event.currentTarget;
	const response = await fetch("/api/memories", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ category: form.elements.category.value, content: form.elements.content.value, createdAt: `${form.elements.createdAt.value}T12:00:00.000Z` }) });
	if (response.ok) { form.reset(); memoryCreateDialog.close(); await loadMemories(); }
});
void loadMemoryProposals();
if (activeView === "memories") void loadMemories();
