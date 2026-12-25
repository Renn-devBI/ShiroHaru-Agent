
(function() {
  function hideSplash() {
    var el = document.getElementById('startup-splash');
    if (el) {
      el.classList.add('is-hidden');
      el.style.setProperty('display', 'none', 'important');
      el.style.setProperty('opacity', '0', 'important');
      el.style.setProperty('pointer-events', 'none', 'important');
      el.style.setProperty('visibility', 'hidden', 'important');
    }
    var sb = document.getElementById('sidebar-backdrop');
    if (sb && !sb.classList.contains('is-open')) {
      sb.classList.add('hidden');
    }
    document.querySelectorAll('.modal-backdrop, .image-lightbox-backdrop, .shiro-lightbox-backdrop').forEach(function(m) {
      if (!m.classList.contains('hidden') && !m.classList.contains('is-open') && m.style.display !== 'flex') {
        m.classList.add('hidden');
      }
    });
  }
  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    hideSplash(); setTimeout(hideSplash, 120);
  } else {
    document.addEventListener('DOMContentLoaded', function() { hideSplash(); setTimeout(hideSplash, 120); }, { once: true });
  }
  hideSplash(); setTimeout(hideSplash, 600);
})();

function dismissStartupSplash() {
    const splash = document.getElementById('startup-splash');
    if (!splash) return;
    splash.classList.add('is-hidden');
    splash.style.opacity = '0';
    splash.style.pointerEvents = 'none';
    setTimeout(() => {
        if (splash && splash.parentNode) {
            splash.style.display = 'none';
        }
    }, 320);
}
window.dismissStartupSplash = dismissStartupSplash;

// DOM Elements
const chatViewport = document.getElementById('chat-viewport');
const chatMessages = document.getElementById('chat-messages');
const userInput = document.getElementById('user-input');
const sendBtn = document.getElementById('send-btn');
const stopBtn = document.getElementById('stop-btn');
const resetBtn = document.getElementById('reset-btn');
const memoryCount = document.getElementById('memory-count');
const status = document.getElementById('status');

// Notifikasi pojok kanan bawah (non-blocking & dapat ditutup)
function _dismissToastEl(el) {
    if (el && el.parentNode) {
        el.remove();
    }
}

function showToast(message, duration = 3000) {
    if (window.shiroDesktop && typeof window.shiroDesktop.notify === 'function' && window.nativeOsNotificationsEnabled !== false) {
        window.shiroDesktop.notify('ShiroHaru', String(message || ''));
        return;
    }
    const stack = document.getElementById('toast-stack');
    if (!stack) { console.log(message); return; }
    const el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.innerHTML = `
        <i class="ph ph-info toast-icon" aria-hidden="true"></i>
        <div class="toast-body">
            <div class="toast-subtitle">${escapeHtml(message)}</div>
        </div>
        <button type="button" class="toast-close-btn" title="${escapeHtml(t('close_notif_tooltip'))}" aria-label="${escapeHtml(t('close_notif_tooltip'))}">
            <i class="ph ph-x"></i>
        </button>
    `;
    let timer = null;
    const armTimer = (ms) => {
        if (ms > 0) timer = setTimeout(() => _dismissToastEl(el), ms);
    };
    const closeBtn = el.querySelector('.toast-close-btn');
    if (closeBtn) {
        closeBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (timer) clearTimeout(timer);
            _dismissToastEl(el);
        });
    }
    el.addEventListener('mouseenter', () => {
        if (timer) { clearTimeout(timer); timer = null; }
    });
    el.addEventListener('mouseleave', () => armTimer(Math.min(duration, 2000)));
    stack.appendChild(el);
    armTimer(duration);
}

function dismissSessionDoneNotifications(sessionId) {
    const stack = document.getElementById('toast-stack');
    if (!stack || !sessionId) return;
    stack.querySelectorAll('.toast-session-notif').forEach((node) => {
        if (node.dataset.sessionId === sessionId) {
            _dismissToastEl(node);
        }
    });
}

function showSessionDoneNotification({ sessionId, sessionTitle, isError = false, errorText = '' } = {}) {
    if (!notificationsEnabled) return;
    const safeTitle = sessionTitle || getSessionTitleById(sessionId);
    const titleTxt = isError ? t('session_error_title') : t('session_done_title');
    const subTxt = isError
        ? `${safeTitle}${errorText ? ` — ${errorText}` : ''}`
        : `${safeTitle} · ${t('session_done_desc')}`;
    if (window.shiroDesktop && typeof window.shiroDesktop.notify === 'function' && window.nativeOsNotificationsEnabled !== false) {
        window.shiroDesktop.notify(titleTxt, subTxt);
        return;
    }
    const stack = document.getElementById('toast-stack');
    if (!stack || !sessionId) return;
    dismissSessionDoneNotifications(sessionId);

    const isOtherSession = sessionId !== activeSessionId;

    const el = document.createElement('div');
    el.className = `toast toast-session-notif ${isError ? 'toast-error' : 'toast-done'}`;
    el.dataset.sessionId = sessionId;
    el.setAttribute('role', 'status');
    el.innerHTML = `
        <i class="ph-fill ${isError ? 'ph-warning-circle' : 'ph-check-circle'} toast-icon" aria-hidden="true"></i>
        <div class="toast-body">
            <div class="toast-title">${escapeHtml(titleTxt)}</div>
            <div class="toast-subtitle">${escapeHtml(subTxt)}</div>
        </div>
        <div class="toast-actions">
            ${isOtherSession ? `<button type="button" class="toast-open-btn">${escapeHtml(t('open_session_btn'))}</button>` : ''}
            <button type="button" class="toast-mute-btn" title="${escapeHtml(t('mute_notif_tooltip'))}" aria-label="${escapeHtml(t('mute_notif_tooltip'))}">
                <i class="ph ph-bell-slash"></i>
            </button>
            <button type="button" class="toast-close-btn" title="${escapeHtml(t('close_notif_tooltip'))}" aria-label="${escapeHtml(t('close_notif_tooltip'))}">
                <i class="ph ph-x"></i>
            </button>
        </div>
    `;

    let timer = null;
    const autoCloseMs = isOtherSession ? 0 : 8000;
    const armTimer = (ms) => {
        if (ms > 0) timer = setTimeout(() => _dismissToastEl(el), ms);
    };

    const openBtn = el.querySelector('.toast-open-btn');
    if (openBtn) {
        openBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (timer) clearTimeout(timer);
            _dismissToastEl(el);
            switchSession(sessionId);
        });
    }
    const muteBtn = el.querySelector('.toast-mute-btn');
    if (muteBtn) {
        muteBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (timer) clearTimeout(timer);
            _dismissToastEl(el);
            toggleNotificationsEnabled(false);
        });
    }
    const closeBtn = el.querySelector('.toast-close-btn');
    if (closeBtn) {
        closeBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (timer) clearTimeout(timer);
            _dismissToastEl(el);
        });
    }
    el.addEventListener('mouseenter', () => {
        if (timer) { clearTimeout(timer); timer = null; }
    });
    el.addEventListener('mouseleave', () => {
        if (autoCloseMs > 0) armTimer(3500);
    });

    stack.appendChild(el);
    if (autoCloseMs > 0) armTimer(autoCloseMs);
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
const typingIndicator = document.getElementById('typing-indicator');

// Session & Sidebar Controls
const appLayout = document.querySelector('.app-layout');
const newChatBtn = document.getElementById('new-chat-btn');
const sessionSelect = document.getElementById('session-select');
const deleteChatBtn = document.getElementById('delete-chat-btn');
const chatSidebar = document.getElementById('chat-sidebar');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');
const openSidebarBtn = document.getElementById('open-sidebar-btn');
const closeSidebarBtn = document.getElementById('close-sidebar-btn');
const sidebarNewChatBtn = document.getElementById('sidebar-new-chat-btn');
const sidebarSessionList = document.getElementById('sidebar-session-list');
const sidebarMemoryCount = document.getElementById('sidebar-memory-count');
const sidebarPipelineBtn = document.getElementById('sidebar-pipeline-btn');
const sidebarSettingsBtn = document.getElementById('sidebar-settings-btn');

// Document Upload Controls
const uploadDocBtn = document.getElementById('upload-doc-btn');
const docFileInput = document.getElementById('doc-file-input');
const docPreviewBar = document.getElementById('document-preview-bar');
const docPreviewName = document.getElementById('doc-preview-name');
const docPreviewSub = document.getElementById('doc-preview-sub');
const removeDocBtn = document.getElementById('remove-doc-btn');

// Profile data (global)
let userProfile = null;
let aiProfile = null;
let triggerTimer;

// State tracking (per-session concurrent runs, Antigravity-style switching)
const sessionRuns = new Map();
const sessionQueues = new Map();
const unreadDoneSessions = new Set();
let serverRunningSessions = new Set();
const recentlyAbortedSessions = new Map();
const ABORT_COOLDOWN_MS = 15000;
let sessionSwitchSeq = 0;

let activeSessionId = 'default';
let attachedDocument = null;
let attachedImage = null;
let attachedDocuments = [];
let attachedImages = [];
let attachedVideos = [];
let pendingUploads = [];
let queuedPanelCollapsed = false;
let inFlightUploadsCount = 0;
let activeUploadPromises = [];
let enableTrainingLogging = true;
let roleplayEnabled = false;
let notificationsEnabled = localStorage.getItem('shiro_notifications_enabled') !== 'false';
let currentLang = localStorage.getItem('shiro_lang') || 'en';
let currentUILang = currentLang;

function getSessionQueue(sid = activeSessionId) {
    const key = sid || 'default';
    if (!sessionQueues.has(key)) {
        sessionQueues.set(key, []);
    }
    return sessionQueues.get(key);
}

function isSessionActivelyRunningLocally(sid = activeSessionId) {
    const key = sid || 'default';
    const r = sessionRuns.get(key);
    return Boolean(r && r.isRunning && !r.aborted);
}

function isSessionRecentlyAborted(sid = activeSessionId) {
    const key = sid || 'default';
    const ts = recentlyAbortedSessions.get(key);
    if (!ts) return false;
    if (Date.now() - ts >= ABORT_COOLDOWN_MS) {
        recentlyAbortedSessions.delete(key);
        return false;
    }
    return true;
}

function isSessionRunning(sid = activeSessionId) {
    const key = sid || 'default';
    if (isSessionActivelyRunningLocally(key)) return true;
    if (isSessionRecentlyAborted(key)) return false;
    return serverRunningSessions.has(key);
}

function isActiveSessionGenerating() {
    return isSessionActivelyRunningLocally(activeSessionId || 'default');
}

function isAnySessionRunning() {
    for (const r of sessionRuns.values()) {
        if (r && r.isRunning) return true;
    }
    return serverRunningSessions.size > 0;
}

function getSessionTitleById(sid) {
    if (!sid) return 'Chat';
    const found = (currentSessionsData || []).find(s => s.id === sid);
    if (found && found.title) return found.title;
    const run = sessionRuns.get(sid);
    if (run && run.sessionTitle) return run.sessionTitle;
    return `Chat ${String(sid).slice(0, 6)}`;
}

function detachRunDOMRefs(run) {
    if (!run) return;
    run.userMsgEl = null;
    run.assistantMsgEl = null;
    run.assistantBubble = null;
    run.assistantTextEl = null;
}

function detachAllRunDOMRefs() {
    for (const run of sessionRuns.values()) {
        detachRunDOMRefs(run);
    }
}

function updateSidebarRunningIndicators() {
    if (sidebarSessionList) {
        sidebarSessionList.querySelectorAll('.session-item[data-session-id]').forEach((item) => {
            const sid = item.dataset.sessionId;
            const running = isSessionRunning(sid);
            const hasUnread = !running && unreadDoneSessions.has(sid) && sid !== activeSessionId;
            item.classList.toggle('is-running', running);
            item.classList.toggle('is-unread-done', hasUnread);
            const content = item.querySelector('.session-item-content');
            if (!content) return;
            const oldRunBadge = content.querySelector('.session-running-badge');
            const oldDoneDot = content.querySelector('.session-done-dot');
            if (running) {
                if (oldDoneDot) oldDoneDot.remove();
                if (!oldRunBadge) {
                    const badge = document.createElement('span');
                    badge.className = 'session-running-badge';
                    badge.title = t('session_running_label');
                    badge.innerHTML = '<span class="ag-spinner-ring" aria-hidden="true"></span>';
                    const pinBadge = content.querySelector('.session-pin-badge');
                    if (pinBadge) content.insertBefore(badge, pinBadge);
                    else content.appendChild(badge);
                }
            } else {
                if (oldRunBadge) oldRunBadge.remove();
                if (hasUnread) {
                    if (!oldDoneDot) {
                        const dot = document.createElement('span');
                        dot.className = 'session-done-dot';
                        dot.title = t('session_done_title');
                        const pinBadge = content.querySelector('.session-pin-badge');
                        if (pinBadge) content.insertBefore(dot, pinBadge);
                        else content.appendChild(dot);
                    }
                } else if (oldDoneDot) {
                    oldDoneDot.remove();
                }
            }
        });
    }
    document.querySelectorAll('#sidebar-projects-tree .ag-proj-conv-item[data-session-id], #sidebar-pinned-list .ag-pinned-item[data-session-id]').forEach((item) => {
        const sid = item.dataset.sessionId;
        const running = isSessionRunning(sid);
        const hasUnread = !running && unreadDoneSessions.has(sid) && sid !== activeSessionId;
        item.classList.toggle('is-running', running);
        item.classList.toggle('is-unread-done', hasUnread);
        const rowTarget = item.classList.contains('ag-pinned-item') ? (item.querySelector('.ag-pinned-item-top') || item) : item;
        const oldRun = rowTarget.querySelector('.ag-conv-run-indicator');
        const oldDot = rowTarget.querySelector('.ag-conv-done-dot');
        if (running) {
            if (oldDot) oldDot.remove();
            if (!oldRun) {
                const sp = document.createElement('span');
                sp.className = 'ag-conv-run-indicator';
                sp.title = t('session_running_label');
                sp.innerHTML = '<span class="ag-spinner-ring" aria-hidden="true"></span>';
                rowTarget.insertBefore(sp, rowTarget.firstChild);
            }
        } else {
            if (oldRun) oldRun.remove();
            if (hasUnread) {
                if (!oldDot) {
                    const dot = document.createElement('span');
                    dot.className = 'ag-conv-done-dot';
                    dot.title = t('session_done_title');
                    rowTarget.insertBefore(dot, rowTarget.firstChild);
                }
            } else if (oldDot) {
                oldDot.remove();
            }
        }
    });
    if (sessionSelect) {
        Array.from(sessionSelect.options).forEach((opt) => {
            const sid = opt.value;
            const found = (currentSessionsData || []).find(s => s.id === sid);
            if (!found) return;
            const baseTxt = (found.pinned ? '📌 ' : '') + (found.title || `Chat ${sid.slice(0, 6)}`);
            if (isSessionRunning(sid)) opt.textContent = `⏳ ${baseTxt}`;
            else if (unreadDoneSessions.has(sid) && sid !== activeSessionId) opt.textContent = `✓ ${baseTxt}`;
            else opt.textContent = baseTxt;
        });
    }
}

function reattachActiveSessionRunDOM(run) {
    if (!run || !run.isRunning || run.sessionId !== activeSessionId) return;
    if (run.latestPlanReady && typeof renderPlanVerificationCard === 'function') {
        renderPlanVerificationCard(run.latestPlanReady);
    }
    if ((run.latestPlan || run.latestPendingAction) && typeof createOrUpdateAgentWorkspaceCard === 'function') {
        createOrUpdateAgentWorkspaceCard(run.lastAgentTaskId, run.latestPlan || null, run.latestAgentStepEvent || null, run.latestPendingAction || null);
    }
    const hasProgress = Boolean(
        run.streamText
        || run.liveThoughtText
        || (run.liveAgentSteps && run.liveAgentSteps.length)
        || (run.liveArtifacts && run.liveArtifacts.length)
        || run.activeAgentAction
        || run.latestPlan
        || run.latestPlanReady
        || run.latestPendingAction
    );
    if (!hasProgress) {
        showTyping(true, run.statusText || t('status_thinking'));
        return;
    }
    showTyping(false);
    const hasAgentProgress = Boolean((run.liveAgentSteps && run.liveAgentSteps.length) || (run.liveThoughtText && run.liveThoughtText.trim()));
    if (!run.assistantMsgEl && chatMessages && run.finalData && run.finalData.assistant_message_id) {
        try {
            const existingSaved = chatMessages.querySelector(`.message.assistant[data-msg-id="${CSS.escape(run.finalData.assistant_message_id)}"]`);
            if (existingSaved) {
                run.assistantMsgEl = existingSaved;
                run.assistantBubble = existingSaved.querySelector('.bubble');
                run.assistantTextEl = existingSaved.querySelector('.msg-text');
                return;
            }
        } catch (_) {}
    }
    if (!run.assistantMsgEl) {
        run.assistantMsgEl = addMessage(
            'assistant',
            run.streamText || '',
            run.activeAssistantImgUrl,
            null,
            null,
            null,
            null,
            run.activeAgentAction,
            null,
            false,
            {
                agent_steps: run.liveAgentSteps,
                thought_content: run.liveThoughtText,
                thought_duration_sec: run.liveThoughtDuration,
                artifacts: run.liveArtifacts,
                is_running: hasAgentProgress,
                is_streaming_mount: true
            }
        );
        if (run.assistantMsgEl) {
            run.assistantBubble = run.assistantMsgEl.querySelector('.bubble');
            run.assistantTextEl = run.assistantMsgEl.querySelector('.msg-text');
            if (run.assistantTextEl && run.streamText) {
                let disp = run.streamText;
                if (((disp.match(/```/g) || []).length) % 2 === 1) disp += '\n```';
                run.assistantTextEl.innerHTML = parseMessageContent(disp);
                if (typeof hljs !== 'undefined') {
                    run.assistantMsgEl.querySelectorAll('pre code[class*="language-"]').forEach(block => {
                        try { hljs.highlightElement(block); } catch (_) {}
                    });
                }
                syncQuickCodeDownloadsInMsg(run.assistantMsgEl);
            }
        }
    }
}

function syncActiveSessionUI() {
    const run = sessionRuns.get(activeSessionId || 'default');
    const runningHere = Boolean(run && run.isRunning);
    setInputLock(runningHere);
    renderQueuedMessagesPanel();
    if (pipelineNavDot) {
        pipelineNavDot.classList.toggle('hidden', !runningHere);
    }
    if (runningHere) {
        if (status) status.textContent = run.statusText || t('status_thinking');
        reattachActiveSessionRunDOM(run);
    } else if (isSessionRunning(activeSessionId)) {
        showTyping(true, t('status_thinking'));
        if (status) status.textContent = t('status_thinking');
    } else {
        showTyping(false);
        if (status) status.textContent = t('status_ready');
    }
    updateSidebarRunningIndicators();
}

// State Mode Konteks Antigravity khusus ShiroHaru-Lyra-2 (Qwen4-35B-A3B) & ShiroHaru-Lyra-Agent (Qwen3.8-27B)
const LYRA2_DISPLAY_NAME = 'ShiroHaru-Lyra-2';
const LYRA_DISPLAY_NAME = 'ShiroHaru-Lyra-Agent';
const LYRA_TIER_LABELS = {
    low: 'ShiroHaru-Lyra Low',
    medium: 'ShiroHaru-Lyra Medium',
    high: 'ShiroHaru-Lyra High',
    extra_high: 'ShiroHaru-Lyra Extra High',
    ultra_high: 'ShiroHaru-Lyra Ultra High'
};
let activeLyraTier = 'high';
let isLyraActive = false;
let isSwitchingLyraTier = false;

function isQwen38UncensoredPath(path) {
    if (!path) return false;
    const base = String(path).split('/').pop().split('\\').pop().toLowerCase();
    const hasQwen38 = base.includes('qwen3.8') || base.includes('qwen3_8') || base.includes('qwen38') || base.includes('qwen-3.8');
    const has27b = base.includes('27b');
    const hasUnc = base.includes('uncensored') || base.includes('hauhaucs') || base.includes('abliterated');
    return hasQwen38 && has27b && hasUnc;
}

function isQwen435bUncensoredPath(path) {
    if (!path) return false;
    const base = String(path).split('/').pop().split('\\').pop().toLowerCase();
    const hasQwen4 = base.includes('qwen4') || base.includes('qwen-4') || base.includes('qwen_4');
    return hasQwen4 && base.includes('35b');
}

function getModelDisplayName(path, modelInfoMap = null) {
    if (!path) return '';
    if (path === 'auto') return 'Auto-Detect';
    if (isQwen435bUncensoredPath(path)) return LYRA2_DISPLAY_NAME;
    if (isQwen38UncensoredPath(path)) return LYRA_DISPLAY_NAME;
    if (modelInfoMap && modelInfoMap[path] && modelInfoMap[path].name) {
        return modelInfoMap[path].name;
    }
    return String(path).split('/').pop().split('\\').pop().replace('.gguf', '');
}

// Kamus Bahasa UI (ID & EN)
const SHIRO_I18N = {
    id: {
        new_chat: 'Chat baru',
        close_sidebar: 'Tutup sidebar',
        open_sidebar: 'Buka sidebar',
        chat_history: 'Riwayat percakapan',
        memory_base: 'Basis ingatan',
        memory_facts_tooltip: 'Jumlah fakta yang diingat Shiro',
        facts_unit: 'fakta',
        pipeline_title: 'Alur eksekusi',
        inspector: 'Inspektur',
        settings: 'Pengaturan',
        configuration: 'Konfigurasi',
        connected: 'Terhubung',
        active_model_tooltip: 'Model aktif saat ini',
        pinned_messages_tooltip: 'Pesan yang disematkan (PIN)',
        pinned_short: 'PIN',
        pinned_messages_title: 'Pesan Tersemat di Sesi Ini',
        pinned_empty: 'Belum ada pesan yang disematkan di sesi ini. Klik ikon PIN pada pesan mana pun untuk menyimpannya di sini.',
        pinned_badge: 'Disematkan',
        pin_msg: 'Sematkan pesan (PIN)',
        unpin_msg: 'Lepas sematan (Unpin)',
        msg_pinned_toast: 'Pesan disematkan ke daftar PIN',
        msg_unpinned_toast: 'Sematan pesan dilepas',
        switch_lang_tooltip: 'Ganti Bahasa UI (ID / EN)',
        active_memory_tooltip: 'Jumlah ingatan aktif',
        memory_label: 'Ingatan:',
        reset_session_tooltip: 'Hapus percakapan sesi ini',
        welcome_greeting: 'Halo. Ada yang bisa ShiroHaru bantu hari ini?',
        new_session_greeting: 'Sesi baru siap. Apa yang ingin Anda kerjakan?',
        latest_messages: 'Pesan terbaru',
        scroll_bottom_tooltip: 'Gulir ke pesan terbaru',
        doc_ready_sub: 'Siap dirangkum atau diperiksa',
        remove_doc: 'Hapus dokumen',
        img_ready_sub: 'Siap dianalisis',
        remove_img: 'Hapus gambar',
        input_placeholder: 'Tulis perintah Agent, @ untuk file/project, atau / untuk skills...',
        menu_app: 'ShiroHaru',
        menu_workspace: 'Workspace',
        menu_view: 'View',
        menu_window: 'Window',
        menu_quota: 'Kuota Pemakaian & Akun',
        menu_quit: 'Keluar dari ShiroHaru',
        menu_open_project: 'Buka Folder Project...',
        menu_clear_all_chats: 'Hapus Semua Percakapan',
        menu_toggle_sidebar: 'Tampilkan / Sembunyikan Sidebar Kiri',
        menu_toggle_inspector: 'Tampilkan / Sembunyikan Panel View',
        menu_toggle_theme: 'Ganti Tema Terang / Gelap',
        menu_zoom_in: 'Perbesar (Zoom In)',
        menu_zoom_out: 'Perkecil (Zoom Out)',
        menu_zoom_reset: 'Reset Zoom',
        menu_minimize: 'Perkecil Jendela',
        menu_maximize: 'Perbesar / Pulihkan',
        menu_reload: 'Muat Ulang Jendela',
        menu_always_top: 'Selalu di Atas',
        menu_relaunch_admin: 'Jalankan Ulang sebagai Administrator (UAC)',
        view_panel_btn: 'View',
        view_explorer: 'Explorer',
        view_preview: 'Pratinjau',
        view_terminal: 'Terminal',
        projects_label: 'Project',
        pinned_conversations_label: 'Percakapan Tersemat',
        pin_conversation_tooltip: 'Sematkan percakapan',
        unpin_conversation_tooltip: 'Lepas sematan',
        clear_all_chats_tooltip: 'Hapus semua riwayat percakapan',
        automations_title: 'Automations',
        automations_hint: 'Jadwal',
        automations_sub: 'Jadwalkan tugas AI Agent otomatis secara berkala dan terima notifikasi Windows saat selesai.',
        auto_name_label: 'Nama Tugas',
        auto_interval_label: 'Jalankan Setiap',
        auto_prompt_label: 'Instruksi Agent',
        auto_create_btn: 'Buat Automation',
        sign_in_google: 'Masuk dengan Google',
        sync_sessions_projects: 'Sinkronkan sesi & project',
        hero_subtitle: 'AI Software & Windows System Agent Otonom',
        chip_analyze: 'Analisis @project',
        chip_create: 'Buat & Jalankan Skrip',
        chip_open_project: 'Buka Project',
        agent_capabilities_title: 'Kemampuan Otonom AI Agent',
        agent_capabilities_sub: 'Atur kecerdasan workspace, snapshot keamanan berkas, loop auto-fix, dan notifikasi Windows.',
        cap_self_heal_title: 'Verifikasi Otomatis & Loop Self-Heal',
        cap_self_heal_desc: 'Otomatis mendiagnosis kegagalan perintah/kode dan memperbaikinya sebelum selesai.',
        cap_snapshots_title: 'Snapshot Cadangan Berkas Otomatis',
        cap_snapshots_desc: 'Membuat salinan cadangan sebelum agent menimpa atau menghapus file.',
        cap_compact_title: 'Kompaksi Konteks Cerdas',
        cap_compact_desc: 'Menjaga riwayat tool multi-langkah tetap ringkas dalam batas token.',
        cap_index_title: 'Pengindeksan Workspace @ Mendalam',
        cap_index_desc: 'Mengindeks folder dan berkas project otomatis untuk penandaan @ instan.',
        cap_artifacts_title: 'Buka Pratinjau Otomatis di Panel View',
        cap_artifacts_desc: 'Menampilkan kode atau artefak yang diperiksa di inspektur sisi kanan.',
        cap_win_notif_title: 'Notifikasi Native Windows',
        cap_win_notif_desc: 'Kirim notifikasi tugas lewat Windows Notification Center.',
        cap_timeout_title: 'Batas Waktu PowerShell (detik)',
        cap_timeout_desc: 'Durasi eksekusi maksimum per langkah perintah.',
        optional_features_title: 'Modul Opsional & Lanjutan',
        optional_features_sub: 'Fitur tambahan dinonaktifkan secara default agar antarmuka tetap bersih.',
        google_auth_title: 'Autentikasi Akun Google & Sinkronisasi',
        google_auth_sub: 'Masuk sekali klik dengan Google untuk menyinkronkan sesi, project, dan kuota akun.',
        usage_quota_title: 'Kuota Pemakaian & Batas Akses',
        usage_quota_sub: 'Batas jendela 5 jam dan batas mingguan 7 hari di-reset secara otomatis.',
        quota_5h_label: 'Batas 5 Jam Bergulir',
        quota_7d_label: 'Batas Mingguan (7 Hari)',
        workspace_profile_title: 'Profil Workspace',
        display_name_label: 'Nama Tampilan',
        assistant_name_label: 'Nama Asisten',
        view_usage_btn: 'Lihat Kuota',
        usage_popover_title: 'Pemakaian Kuota',
        weekly_limit_label: 'Batas Mingguan',
        five_hour_limit_label: 'Batas 5 Jam',
        configure_keys_btn: 'API Keys',
        account_btn: 'Akun',
        gemini_auto_switch_title: 'Auto-Switch Model Gemini Free / Kuota Lebih Besar',
        gemini_auto_switch_desc: 'Otomatis berpindah ke model Gemini yang tersedia jika model aktif terkena limit (429) atau tidak tersedia (404).',
        open_console_btn: 'Buka Google Cloud Console',
        doc_input_placeholder: "Ketik perintah (contoh: 'Rangkum isi berkas ini' atau 'Periksa kode ini')...",
        attach_file_tooltip: 'Lampirkan banyak berkas sekaligus (kode, video MP4/WebM/MOV, PDF, Word, ZIP, TXT, dll.)',
        files_btn: 'Berkas',
        attach_img_tooltip: 'Lampirkan gambar',
        images_btn: 'Gambar',
        open_cam_tooltip: 'Ambil foto dengan kamera',
        camera_btn: 'Kamera',
        send_msg_tooltip: 'Kirim pesan (Enter)',
        stop_resp_tooltip: 'Hentikan respons',
        status_ready: 'Siap',
        status_thinking: 'Shiro sedang berpikir...',
        status_typing: 'Shiro sedang mengetik...',
        status_processing: 'Shiro sedang memproses...',
        status_input_locked: 'Shiro sedang memproses... Mohon tunggu sebentar...',
        status_tool_running: 'Sedang mengeksekusi instruksi...',
        status_stopped: 'Dihentikan',
        status_extracting: 'Mengekstrak berkas...',
        status_doc_ready: 'Berkas siap',
        download_code: 'Unduh',
        download_code_tooltip: 'Unduh kode sebagai berkas',
        downloaded_code: 'Tersimpan',
        quick_files_btn: 'Unduh File',
        quick_files_tooltip: 'Unduh cepat berkas & kode dari AI tanpa scroll',
        download_all_files: 'Unduh semua',
        ai_generated_tag: 'Dari AI',
        copy_code: 'Salin',
        copy_code_tooltip: 'Salin kode ke papan klip',
        copied_code: 'Tersalin',
        shortcut_send: 'kirim',
        shortcut_newline: 'baris baru',
        camera_inactive: 'Kamera tidak aktif',
        switch_camera: 'Ganti kamera',
        capture_photo: 'Ambil foto',
        pipeline_sub: 'Geser node untuk menata ulang. Hanya mengubah tampilan, eksekusi tetap sama.',
        fullscreen: 'Layar penuh',
        settings_subtitle: 'Konfigurasi bahasa, privasi training, profil, model inferensi, API, dan tampilan',
        tab_user: 'Anda',
        tab_privacy: 'Privasi',
        tab_model: 'Model',
        tab_theme: 'Tema',
        chat_options: 'Menu opsi percakapan',
        menu_share_chat: 'Bagikan percakapan',
        menu_files_chat: 'File dalam percakapan ini',
        menu_pin_chat: 'Sematkan',
        menu_unpin_chat: 'Lepas sematan',
        menu_rename_chat: 'Ganti nama',
        menu_pinned_msgs: 'Pesan tersemat',
        menu_export_chat: 'Ekspor percakapan',
        menu_lang_switch: 'Ganti Bahasa (ID / EN)',
        rename_chat_title: 'Ganti nama percakapan',
        rename_chat_sub: 'Beri nama yang mudah diingat untuk sesi obrolan ini',
        rename_input_label: 'Judul percakapan baru',
        cancel: 'Batal',
        save: 'Simpan',
        delete: 'Hapus',
        chat_copied_toast: 'Teks percakapan berhasil disalin ke papan klip',
        no_files_in_chat: 'Belum ada file terlampir di percakapan ini',
        session_pinned_toast: 'Percakapan disematkan ke daftar teratas',
        session_unpinned_toast: 'Sematan percakapan dilepas',
        session_renamed_toast: 'Nama percakapan berhasil diubah',
        export_started_toast: 'Mengunduh berkas percakapan...',
        quick_prefs_title: 'Preferensi Bahasa & Data Training',
        ui_language_label: 'Bahasa Antarmuka',
        ui_language_help: 'Pilih bahasa tampilan aplikasi Web UI. Perubahan diterapkan seketika tanpa memuat ulang halaman.',
        ai_error_logs_title: 'Log Error AI',
        ai_error_logs_desc: 'Catat dan ekspor penyebab error dari seluruh model AI tanpa menyimpan kunci API.',
        ai_error_logs_refresh: 'Muat Ulang',
        ai_error_logs_clear: 'Hapus Log',
        ai_error_logs_empty: 'Belum ada error AI tercatat.',
        privacy_training_header: 'Privasi Memori & Dataset Training',
        training_toggle_title: 'Simpan Data untuk Training Model',
        training_toggle_desc: 'Jika dinonaktifkan (OFF), ingatan hanya berlaku selama 1 sesi aktif dan tidak akan direkam ke dataset training model.',
        training_status_on: 'Status: AKTIF — Percakapan direkam untuk meningkatkan kecerdasan model.',
        training_status_off: 'Status: NONAKTIF (Mode Sesi Privat) — Ingatan hanya disimpan selama 1 sesi aktif, tidak direkam untuk training.',
        training_toast_on: 'Perekaman data training DIAKTIFKAN',
        training_toast_off: 'Mode Privat AKTIF: Hanya mengingat 1 sesi tanpa merekam data training',
        user_photo_label: 'Foto profil Anda',
        user_photo_help: 'Format gambar persegi (JPG, PNG, WEBP) disarankan.',
        user_name_label: 'Nama panggilan',
        user_name_placeholder: 'Nama Anda',
        user_name_help: 'Digunakan Shiro saat menyapa Anda dalam percakapan.',
        user_desc_label: 'Catatan konteks tentang Anda',
        user_desc_placeholder: 'Misalnya bidang pekerjaan, bahasa pemrograman favorit, atau gaya penjelasan yang disukai',
        save_user_profile: 'Simpan profil Anda',
        ai_photo_label: 'Foto avatar asisten',
        ai_photo_help: 'Ditampilkan pada setiap pesan balasan asisten.',
        ai_name_label: 'Nama asisten',
        ai_desc_label: 'Karakter dan instruksi gaya bicara',
        ai_desc_placeholder: 'Tentukan karakter, nada bicara, dan batasan perilaku asisten',
        ai_desc_help: 'Kosongkan untuk kembali ke karakter bawaan Shiro (adik manja). Jika diisi (misal Megumin pemalu), peran bawaan digantikan sesuai karakter yang Anda tentukan secara dinamis.',
        save_ai_profile: 'Simpan profil asisten',
        main_llm_title: 'Model bahasa utama',
        select_gguf_label: 'Pilih berkas model (.gguf)',
        select_gguf_help: 'Berkas .gguf di dalam direktori model/ dipindai secara otomatis.',
        model_folder_hint: 'Salin berkas .gguf baru ke folder model/ lalu buka kembali jendela ini untuk memuatnya.',
        apply_model_btn: 'Terapkan model',
        vision_moe_title: 'Orkestrasi visi (MoE)',
        vision_strategy_label: 'Strategi pemrosesan gambar',
        moe_opt_auto: 'Otomatis: gunakan model visi jika model utama berbasis teks',
        moe_opt_concurrent: 'Berdampingan: model visi tetap di VRAM (GPU kapasitas besar)',
        moe_opt_swap: 'Bergantian: muat model secara bergilir (hemat VRAM)',
        moe_opt_off: 'Nonaktif: hanya ekstraksi OCR lokal',
        vision_moe_help: 'Memasangkan Vision Expert dengan model percakapan untuk membaca lampiran visual.',
        save_vision_mode: 'Simpan mode visi',
        theme_presets_label: 'Preset skema warna',
        theme_custom_title: 'Penyesuaian warna kustom',
        theme_bg_label: 'Permukaan latar',
        theme_fg_label: 'Teks utama',
        theme_accent_label: 'Aksen fokus & tautan',
        theme_reset_btn: 'Kembalikan ke tema bawaan',
        api_key_title: 'Kunci autentikasi (API Key)',
        active_key_label: 'Kunci aktif',
        copy_btn: 'Salin',
        api_key_help: 'Sertakan pada header Authorization: Bearer <KEY> atau X-API-Key: <KEY> untuk seluruh endpoint di bawah.',
        regen_api_key: 'Buat ulang API key',
        copy_url_btn: 'Salin URL',
        ep_v1_name: 'Persona Bahasa Indonesia',
        ep_v1_desc: 'Persona Shiro berbahasa Indonesia penuh. Siap dihubungkan ke integrasi WhatsApp, Telegram, atau klien eksternal.',
        ep_v2_name: 'VTuber & VoiceVox',
        ep_v2_desc: 'Keluaran bahasa Jepang terformat [Tag] "..." khusus sintesis suara VoiceVox dan pipeline VTuber.',
        ep_v3_name: 'System Prompt Kustom',
        ep_v3_desc: 'Mengikuti instruksi sistem dari klien sepenuhnya tanpa batasan persona bawaan. Cocok untuk otomasi kode dan riset.',
        image_preview: 'Pratinjau gambar',
        doc_preview: 'Pratinjau berkas',
        copy_text_btn: 'Salin teks',
        open_original_btn: 'Buka asli',
        document_tab: 'Dokumen',
        extracted_text_tab: 'Teks hasil ekstraksi',
        view_doc_action: 'Lihat berkas',
        edit_msg: 'Edit pesan',
        copy_msg: 'Salin pesan',
        copy_reply: 'Salin jawaban',
        regen_reply: 'Buat ulang jawaban',
        no_sessions: 'Belum ada riwayat chat.',
        delete_chat_tooltip: 'Hapus chat ini',
        files_in_chat_title: 'File dalam percakapan',
        no_files_title: 'Belum ada file di chat ini',
        no_files_desc: 'File atau gambar yang dikirimkan akan tersimpan dan dapat dilihat atau dilampirkan kembali di sini.',
        upload_new_file: 'Unggah berkas',
        attach_to_chat: 'Lampirkan ke chat',
        view_file: 'Lihat file',
        file_attached_toast: 'Berkas berhasil dilampirkan ke composer!',
        image_attached_toast: 'Gambar berhasil dilampirkan ke composer!',
        share_modal_title: 'Bagikan percakapan',
        share_modal_sub: 'Tautan unik untuk mengakses percakapan ini secara langsung',
        share_link_label: 'Tautan sesi percakapan',
        copy_link_btn: 'Salin Tautan',
        copied: 'Tersalin!',
        choose_file: 'Pilih Berkas',
        no_file_chosen: 'Belum ada berkas dipilih',
        link_copied_toast: 'Tautan percakapan berhasil disalin ke clipboard!',
        session_not_found_toast: 'Sesi percakapan tidak ditemukan.',
        roleplay_panel_title: 'Mode Roleplay Karakter',
        roleplay_toggle_title: 'Aktifkan Roleplay Bawaan (Shiro)',
        roleplay_toggle_desc: 'Jika aktif, asisten menggunakan persona adik manja Shiro. Jika nonaktif, asisten bekerja penuh sebagai AI Agent profesional ShiroHaru tanpa roleplay atau panggilan Kakak.',
        roleplay_status_on: 'Mode Roleplay AKTIF — Asisten merespons dengan persona hangat khas Shiro.',
        roleplay_status_off: 'Mode Roleplay NONAKTIF — Asisten bekerja sebagai AI Agent penuh ShiroHaru (tanpa roleplay/panggilan Kakak).',
        roleplay_toast_on: 'Mode Roleplay Shiro diaktifkan.',
        roleplay_toast_off: 'Mode Full Agent ShiroHaru diaktifkan (tanpa roleplay).',
        uploading_file: 'Mengunggah berkas...',
        uploading_video: 'Mengunggah video...',
        uploading_image: 'Memuat gambar...',
        video_ready_sub: 'Video siap diputar & dianalisis',
        click_to_play_video: 'Klik untuk memutar video',
        video_preview: 'Pratinjau Video',
        image_preview: 'Pratinjau Gambar',
        image_ready_sub: 'Gambar siap',
        queued_title: 'Pesan Terantre',
        queued_subtitle: 'Terkirim otomatis setelah asisten selesai bekerja',
        sources_browser: 'Sumber Browser',
        session_running_label: 'Sedang berjalan',
        session_done_title: 'Sesi selesai diproses',
        session_done_desc: 'Respons selesai dan siap dibaca.',
        session_error_title: 'Sesi berhenti karena kendala',
        open_session_btn: 'Buka',
        close_notif_tooltip: 'Tutup notifikasi',
        mute_notif_tooltip: 'Nonaktifkan notifikasi sesi',
        notifications_panel_title: 'Notifikasi Sesi',
        notifications_toggle_title: 'Aktifkan Notifikasi Selesai',
        notifications_toggle_desc: 'Jika dinonaktifkan (OFF), popup notifikasi pojok kanan bawah saat sesi selesai tidak akan muncul, namun indikator di sidebar tetap aktif.',
        notifications_status_on: 'Status: AKTIF — Notifikasi muncul saat sesi selesai diproses.',
        notifications_status_off: 'Status: NONAKTIF — Popup notifikasi dimatikan agar tidak mengganggu.',
        notifications_toast_on: 'Notifikasi penyelesaian sesi DIAKTIFKAN',
        notifications_toast_off: 'Notifikasi penyelesaian sesi DINONAKTIFKAN',
        paste_as_text_btn: 'Paste teks langsung',
        click_for_paste_hint: 'Klik · opsi Paste',
        pasted_converted_toast: 'Teks berhasil diubah ke mode teks langsung',
        settings_nav_group: 'Pengaturan',
        settings_projects_group: 'Proyek',
        tab_general: 'Umum',
        tab_application: 'Aplikasi',
        tab_appearance: 'Tampilan',
        tab_models: 'Model & Kunci API',
        tab_skills: 'Skills & Aturan',
        tab_account: 'Akun & Sinkronisasi',
        tab_storage: 'Penyimpanan',
        tab_browsers: 'Browser',
        tab_endpoints: 'Endpoint Server',
        google_logout_tooltip: 'Keluar Akun Google',
        badge_free_quota: 'Gratis / Kuota Besar',
        badge_web_brain: 'Otak Web',
        badge_new: 'Baru',
        mcp_sec_title: 'Gemini MCP (Otak Web & Engine Lokal)',
        mcp_sec_sub: 'Hubungkan Gemini Web sebagai otak AI melalui server MCP bawaan ShiroHaru (port acak otomatis & tunnel Cloudflare bawaan), sementara chat dan eksekusi tool tetap berjalan di ShiroHaru.',
        mcp_toggle_title: 'Aktifkan Gemini MCP (Mode Default Otomatis)',
        mcp_toggle_desc: 'Nonaktif sebelum Anda nyalakan. Saat aktif, ShiroHaru menjalankan server MCP di port acak lokal, membuka tunnel Cloudflare bawaan, memunculkan model Gemini MCP tepat di bawah Gemini Auto, dan menampilkan status koneksi di menu Akun. Salin Link MCP lalu tempelkan ke Gemini Web sebagai konektor otak AI.',
        mcp_port_lbl: 'Port Lokal (Acak):',
        mcp_tunnel_lbl: 'Tunnel:',
        mcp_pin_lbl: 'PIN OAuth:',
        mcp_link_label: 'Link MCP Siap Tempel ke Gemini Web (Konektor / MCP Kustom)',
        mcp_link_placeholder: 'Sedang membuat link tunnel MCP publik...',
        mcp_copy_link: 'Salin Link',
        mcp_copy_pin: 'Salin PIN',
        mcp_open_gemini: 'Buka Gemini Web',
        mcp_regen_tunnel: 'Buat Ulang Tunnel',
        mcp_use_model: 'Pakai Model Gemini MCP',
        mcp_public_ip_lbl: 'IP Publik:',
        mcp_bridge_lbl: 'Bridge MCP:',
        mcp_refresh_status: 'Segarkan IP & Status',
        stg_title: 'Penyimpanan Agen & Pembersihan Otomatis',
        stg_sub: 'File sementara, catatan sesi, dan lampiran chat dibersihkan otomatis bila tidak diperlukan. File proyek dan file yang disematkan tidak pernah disentuh.',
        stg_cat_temp: 'File Sementara & Unduhan',
        stg_cat_brain: 'File Memori Sesi',
        stg_cat_att: 'Lampiran Chat',
        stg_cat_trash: 'Sampah (Masa Tenggang)',
        stg_btn_clear_temp: 'Bersihkan Sementara',
        stg_btn_empty_trash: 'Kosongkan Sampah',
        stg_btn_clear_all: 'Hapus Semua Data Agen',
        stg_rules_title: 'Aturan Retensi & Kuota',
        stg_autoclean_title: 'Bersihkan Data Sementara Otomatis',
        stg_autoclean_desc: 'Otomatis menghapus file sementara setelah tugas selesai dan memadatkan memori sesi yang tidak aktif.',
        stg_grace_lbl: 'Masa Tenggang Sampah (jam)',
        stg_idle_lbl: 'Batas Waktu Sesi Diam (menit)',
        stg_temp_quota_lbl: 'Kuota Sementara (MB)',
        stg_att_quota_lbl: 'Kuota Lampiran (MB)',
        stg_lowdisk_lbl: 'Ambang Disk Rendah (GB)',
        br_detected_title: 'Browser PC Terdeteksi',
        br_detected_sub: 'ShiroHaru secara default memakai browser bawaan. Browser PC hanya dipakai bila Anda memintanya secara eksplisit.',
        br_rescan_btn: 'Pindai Ulang',
        br_scanning: 'Memindai browser terpasang...',
        br_controls_title: 'Target Browser & Kontrol Keamanan',
        br_default_lbl: 'Target Default',
        br_opt_embedded: 'Browser Bawaan ShiroHaru (Default)',
        br_opt_system: 'Browser Sistem PC',
        br_profile_lbl: 'Mode Profil Browser Sistem',
        br_prof_isolated: 'Profil Agen Terisolasi (Paling Aman)',
        br_prof_clone: 'Profil Kloning',
        br_prof_real: 'Profil Pengguna Asli (Wajib Persetujuan Kritikal)',
        br_allow_sys_title: 'Izinkan Agen Menggunakan Browser PC',
        br_allow_sys_desc: 'Mengizinkan membuka browser PC terdeteksi bila diminta secara eksplisit dengan nama browsernya.',
        br_keep_login_title: 'Simpan Login Profil Terisolasi',
        br_keep_login_desc: 'Sematkan profil browser agen terisolasi agar sesi login tidak ikut dibersihkan otomatis.',
        br_adblock_title: 'Pemblokir Iklan & Pelacak (Tab Agen)',
        br_adblock_desc: 'Memblokir jaringan iklan umum, pop-under, dan unduhan file eksekusi berbahaya pada tab agen.',
        br_copyright_notice: 'Catatan: Unduhan web melalui ShiroHaru sepenuhnya atas perintah pengguna. Anda bertanggung jawab mematuhi hak cipta dan ketentuan situs terkait.'
    },
    en: {
        new_chat: 'New chat',
        close_sidebar: 'Close sidebar',
        open_sidebar: 'Open sidebar',
        chat_history: 'Conversation history',
        memory_base: 'Memory base',
        memory_facts_tooltip: 'Number of facts remembered by Shiro',
        facts_unit: 'facts',
        pipeline_title: 'Execution pipeline',
        inspector: 'Inspector',
        settings: 'Settings',
        configuration: 'Configuration',
        connected: 'Connected',
        active_model_tooltip: 'Currently active model',
        pinned_messages_tooltip: 'Pinned messages (PIN)',
        pinned_short: 'PIN',
        pinned_messages_title: 'Pinned Messages in This Session',
        pinned_empty: 'No pinned messages in this session yet. Click the PIN icon on any message to save it here.',
        pinned_badge: 'Pinned',
        pin_msg: 'Pin message',
        unpin_msg: 'Unpin message',
        msg_pinned_toast: 'Message pinned to list',
        msg_unpinned_toast: 'Message unpinned',
        switch_lang_tooltip: 'Switch UI Language (ID / EN)',
        active_memory_tooltip: 'Active memory turns',
        memory_label: 'Memory:',
        reset_session_tooltip: 'Clear this session conversation',
        welcome_greeting: 'Hello. How can ShiroHaru assist you today?',
        new_session_greeting: 'Fresh workspace session ready. What would you like to build or inspect?',
        latest_messages: 'Latest messages',
        scroll_bottom_tooltip: 'Scroll to latest messages',
        doc_ready_sub: 'Ready to summarize or inspect',
        remove_doc: 'Remove file',
        img_ready_sub: 'Ready to analyze',
        remove_img: 'Remove image',
        input_placeholder: 'Write an Agent instruction, @ for files/project, or / for skills...',
        menu_app: 'ShiroHaru',
        menu_workspace: 'Workspace',
        menu_view: 'View',
        menu_window: 'Window',
        menu_quota: 'Usage Quota & Account',
        menu_quit: 'Quit ShiroHaru',
        menu_open_project: 'Open Project Folder...',
        menu_clear_all_chats: 'Delete All Conversations',
        menu_toggle_sidebar: 'Toggle Left Sidebar',
        menu_toggle_inspector: 'Toggle View Inspector',
        menu_toggle_theme: 'Switch Light / Dark Theme',
        menu_zoom_in: 'Zoom In',
        menu_zoom_out: 'Zoom Out',
        menu_zoom_reset: 'Reset Zoom',
        menu_minimize: 'Minimize',
        menu_maximize: 'Maximize / Restore',
        menu_reload: 'Reload Window',
        menu_always_top: 'Always on Top',
        menu_relaunch_admin: 'Restart as Administrator (UAC)',
        view_panel_btn: 'View',
        view_explorer: 'Explorer',
        view_preview: 'Preview',
        view_terminal: 'Terminal',
        projects_label: 'Projects',
        pinned_conversations_label: 'Pinned Conversations',
        pin_conversation_tooltip: 'Pin conversation',
        unpin_conversation_tooltip: 'Unpin conversation',
        clear_all_chats_tooltip: 'Delete all conversation sessions',
        automations_title: 'Automations',
        automations_hint: 'Schedule',
        automations_sub: 'Schedule recurring autonomous agent tasks and notify via Windows Notifications upon completion.',
        auto_name_label: 'Task Name',
        auto_interval_label: 'Run Every',
        auto_prompt_label: 'Agent Instruction',
        auto_create_btn: 'Create Automation',
        sign_in_google: 'Sign in with Google',
        sync_sessions_projects: 'Sync sessions & projects',
        hero_subtitle: 'Autonomous AI Software & Windows System Agent',
        chip_analyze: 'Analyze @project',
        chip_create: 'Create & Execute',
        chip_open_project: 'Open Project',
        agent_capabilities_title: 'Autonomous Agent Capabilities',
        agent_capabilities_sub: 'Control workspace intelligence, file safety snapshots, self-healing verification loops, and Windows notifications.',
        cap_self_heal_title: 'Auto-Verify & Self-Heal Loop',
        cap_self_heal_desc: 'Automatically diagnose command or code failures and iterate fixes before concluding a task.',
        cap_snapshots_title: 'Automatic File Safety Snapshots',
        cap_snapshots_desc: 'Create reversible backups before the agent overwrites or deletes existing files on disk.',
        cap_compact_title: 'Smart Context Auto-Compaction',
        cap_compact_desc: 'Keep long multi-step tool histories crisp to stay well within provider token limits.',
        cap_index_title: 'Deep @ Workspace Indexing',
        cap_index_desc: 'Index active project folders and files automatically for instant @ tagging.',
        cap_artifacts_title: 'Auto-Open Preview in View Panel',
        cap_artifacts_desc: 'Display generated or inspected files inside the right-side Inspector view.',
        cap_win_notif_title: 'Native Windows Notifications',
        cap_win_notif_desc: 'Deliver task alerts via Windows Notification Center instead of in-app banners.',
        cap_timeout_title: 'PowerShell Timeout (seconds)',
        cap_timeout_desc: 'Maximum execution duration per command step.',
        optional_features_title: 'Optional & Legacy Modules',
        optional_features_sub: 'Non-essential features remain disabled by default for a clean desktop workspace.',
        google_auth_title: 'Google Account & Session Sync',
        google_auth_sub: 'One-click sign in to sync conversations, projects, and account quota across launches.',
        usage_quota_title: 'Usage Quota & Rate Limits',
        usage_quota_sub: '5-hour rolling window and 7-day weekly quota resets automatically.',
        quota_5h_label: '5-Hour Rolling Limit',
        quota_7d_label: 'Weekly Limit (7 Days)',
        workspace_profile_title: 'Workspace Profile',
        display_name_label: 'Display Name',
        assistant_name_label: 'Assistant Name',
        view_usage_btn: 'View Usage',
        usage_popover_title: 'Usage',
        weekly_limit_label: 'Weekly limit',
        five_hour_limit_label: '5h limit',
        configure_keys_btn: 'API Keys',
        account_btn: 'Account',
        gemini_auto_switch_title: 'Auto-Switch Free / High-Quota Gemini Model',
        gemini_auto_switch_desc: 'Automatically switch to an available free or higher-quota Gemini version if the selected model hits rate limits (429) or is unavailable (404).',
        open_console_btn: 'Open Google Cloud Console',
        doc_input_placeholder: "Type instructions (e.g., 'Summarize this file' or 'Review this code')...",
        attach_file_tooltip: 'Attach multiple files at once (code, video MP4/WebM/MOV, PDF, Word, ZIP, TXT, etc.)',
        files_btn: 'Files',
        attach_img_tooltip: 'Attach image',
        images_btn: 'Images',
        open_cam_tooltip: 'Take photo with camera',
        camera_btn: 'Camera',
        send_msg_tooltip: 'Send message (Enter)',
        stop_resp_tooltip: 'Stop response',
        status_ready: 'Ready',
        status_thinking: 'Shiro is thinking...',
        status_typing: 'Shiro is typing...',
        status_processing: 'Shiro is processing...',
        status_input_locked: 'Shiro is processing... Please wait...',
        status_tool_running: 'Executing instruction...',
        status_stopped: 'Stopped',
        status_extracting: 'Extracting file...',
        status_doc_ready: 'File ready',
        download_code: 'Download',
        download_code_tooltip: 'Download code as file',
        downloaded_code: 'Downloaded',
        quick_files_btn: 'Downloads',
        quick_files_tooltip: 'Quick download AI files & code without scrolling',
        download_all_files: 'Download all',
        ai_generated_tag: 'AI File',
        copy_code: 'Copy',
        copy_code_tooltip: 'Copy code to clipboard',
        copied_code: 'Copied',
        shortcut_send: 'send',
        shortcut_newline: 'new line',
        camera_inactive: 'Camera inactive',
        switch_camera: 'Switch camera',
        capture_photo: 'Capture photo',
        pipeline_sub: 'Drag nodes to rearrange. Visual layout only; execution remains identical.',
        fullscreen: 'Full screen',
        settings_subtitle: 'Configure language, training privacy, profiles, inference models, API, and appearance',
        tab_user: 'You',
        tab_privacy: 'Privacy',
        tab_model: 'Model',
        tab_theme: 'Theme',
        chat_options: 'Conversation options',
        menu_share_chat: 'Share conversation',
        menu_files_chat: 'Files in this chat',
        menu_pin_chat: 'Pin',
        menu_unpin_chat: 'Unpin',
        menu_rename_chat: 'Rename',
        menu_pinned_msgs: 'Pinned messages',
        menu_export_chat: 'Export chat',
        menu_lang_switch: 'Switch Language (ID / EN)',
        rename_chat_title: 'Rename conversation',
        rename_chat_sub: 'Give this conversation a memorable title',
        rename_input_label: 'New conversation title',
        cancel: 'Cancel',
        save: 'Save',
        delete: 'Delete',
        chat_copied_toast: 'Conversation copied to clipboard',
        no_files_in_chat: 'No files attached in this conversation',
        session_pinned_toast: 'Conversation pinned to top',
        session_unpinned_toast: 'Conversation unpinned',
        session_renamed_toast: 'Conversation renamed successfully',
        export_started_toast: 'Downloading conversation file...',
        quick_prefs_title: 'Language & Training Data Preferences',
        ui_language_label: 'Interface Language',
        ui_language_help: 'Choose the display language for the interface. Changes apply immediately without page reload.',
        ai_error_logs_title: 'AI Error Logs',
        ai_error_logs_desc: 'Record and export error details across all AI models without storing API keys.',
        ai_error_logs_refresh: 'Refresh',
        ai_error_logs_clear: 'Clear Logs',
        ai_error_logs_empty: 'No AI errors recorded yet.',
        privacy_training_header: 'Memory Privacy & Training Dataset',
        training_toggle_title: 'Save Data for Model Training',
        training_toggle_desc: 'When turned OFF, memory only lasts for 1 active session and will not be recorded into model training datasets.',
        training_status_on: 'Status: ON — Conversations are recorded to improve model intelligence.',
        training_status_off: 'Status: OFF (Session-Only Mode) — Memory only persists for 1 active session; no training data is recorded.',
        training_toast_on: 'Training data recording ENABLED',
        training_toast_off: 'Private Session Mode ON: Session-only memory, training logging disabled',
        user_photo_label: 'Your profile photo',
        user_photo_help: 'Square image format (JPG, PNG, WEBP) recommended.',
        user_name_label: 'Display name',
        user_name_placeholder: 'Your Name',
        user_name_help: 'Used by Shiro when addressing you in conversation.',
        user_desc_label: 'Context notes about you',
        user_desc_placeholder: 'E.g. your profession, favorite programming languages, or preferred explanation style',
        save_user_profile: 'Save your profile',
        ai_photo_label: 'Assistant avatar photo',
        ai_photo_help: 'Displayed next to every assistant reply.',
        ai_name_label: 'Assistant name',
        ai_desc_label: 'Persona and speaking style instructions',
        ai_desc_placeholder: 'Define character traits, tone of voice, and assistant behavior guidelines',
        ai_desc_help: 'Leave blank to use default Shiro persona (affectionate sister). If filled (e.g. Megumin), the default roleplay is dynamically replaced by your custom character.',
        save_ai_profile: 'Save assistant profile',
        main_llm_title: 'Primary language model',
        select_gguf_label: 'Select model file (.gguf)',
        select_gguf_help: '.gguf files inside the model/ directory are scanned automatically.',
        model_folder_hint: 'Copy new .gguf files into the model/ folder and reopen this window to load them.',
        apply_model_btn: 'Apply model',
        vision_moe_title: 'Vision orchestration (MoE)',
        vision_strategy_label: 'Image processing strategy',
        moe_opt_auto: 'Auto: use vision model when primary model is text-only',
        moe_opt_concurrent: 'Concurrent: keep vision model in VRAM (high VRAM GPU)',
        moe_opt_swap: 'Swap: load models alternately (saves VRAM)',
        moe_opt_off: 'Off: local OCR extraction only',
        vision_moe_help: 'Pairs the Vision Expert model with the chat model to inspect visual attachments.',
        save_vision_mode: 'Save vision mode',
        theme_presets_label: 'Color scheme presets',
        theme_custom_title: 'Custom color adjustments',
        theme_bg_label: 'Background surface',
        theme_fg_label: 'Primary text',
        theme_accent_label: 'Focus & link accent',
        theme_reset_btn: 'Reset to default theme',
        api_key_title: 'Authentication key (API Key)',
        active_key_label: 'Active key',
        copy_btn: 'Copy',
        api_key_help: 'Include in header Authorization: Bearer <KEY> or X-API-Key: <KEY> for all endpoints below.',
        regen_api_key: 'Regenerate API key',
        copy_url_btn: 'Copy URL',
        ep_v1_name: 'Indonesian Persona',
        ep_v1_desc: 'Full Indonesian Shiro persona. Ready to connect to WhatsApp, Telegram, or external clients.',
        ep_v2_name: 'VTuber & VoiceVox',
        ep_v2_desc: 'Formatted Japanese output [Tag] "..." tailored for VoiceVox speech synthesis and VTuber pipelines.',
        ep_v3_name: 'Custom System Prompt',
        ep_v3_desc: 'Follows client system instructions strictly without default persona constraints. Ideal for code automation and research.',
        image_preview: 'Image preview',
        doc_preview: 'File preview',
        copy_text_btn: 'Copy text',
        open_original_btn: 'Open original',
        document_tab: 'Document',
        extracted_text_tab: 'Extracted text',
        view_doc_action: 'View file',
        edit_msg: 'Edit message',
        copy_msg: 'Copy message',
        copy_reply: 'Copy reply',
        regen_reply: 'Regenerate reply',
        no_sessions: 'No conversation history yet.',
        delete_chat_tooltip: 'Delete this chat',
        files_in_chat_title: 'Files in chat',
        no_files_title: 'No files in this chat yet',
        no_files_desc: 'Files or images uploaded will be saved and can be viewed or re-attached here.',
        upload_new_file: 'Upload file',
        attach_to_chat: 'Attach to chat',
        view_file: 'View file',
        file_attached_toast: 'File attached to composer!',
        image_attached_toast: 'Image attached to composer!',
        share_modal_title: 'Share conversation',
        share_modal_sub: 'Unique link to access this conversation directly',
        share_link_label: 'Conversation session link',
        copy_link_btn: 'Copy Link',
        copied: 'Copied!',
        choose_file: 'Choose File',
        no_file_chosen: 'No file chosen',
        link_copied_toast: 'Conversation link copied to clipboard!',
        session_not_found_toast: 'Conversation session not found.',
        roleplay_panel_title: 'Character Roleplay Mode',
        roleplay_toggle_title: 'Enable Default Roleplay (Shiro)',
        roleplay_toggle_desc: 'When enabled, uses Shiro affectionate sister persona. When disabled, works purely as a professional ShiroHaru AI Agent without roleplay or calling you Kakak.',
        roleplay_status_on: 'Roleplay Mode ON — Assistant responds with Shiro warm sister persona.',
        roleplay_status_off: 'Roleplay Mode OFF — Assistant works as full ShiroHaru AI Agent (no roleplay).',
        roleplay_toast_on: 'Shiro Roleplay mode enabled.',
        roleplay_toast_off: 'Full ShiroHaru Agent mode enabled (roleplay disabled).',
        uploading_file: 'Uploading file...',
        uploading_video: 'Uploading video...',
        uploading_image: 'Loading image...',
        video_ready_sub: 'Video ready to play & analyze',
        click_to_play_video: 'Click to play video',
        video_preview: 'Video Preview',
        image_preview: 'Image Preview',
        image_ready_sub: 'Image ready',
        queued_title: 'Queued Messages',
        queued_subtitle: 'Sends after agent finishes working',
        sources_browser: 'Browser Sources',
        session_running_label: 'Running',
        session_done_title: 'Session completed',
        session_done_desc: 'Response finished and ready to view.',
        session_error_title: 'Session stopped with error',
        open_session_btn: 'Open',
        close_notif_tooltip: 'Dismiss notification',
        mute_notif_tooltip: 'Disable session notifications',
        notifications_panel_title: 'Session Notifications',
        notifications_toggle_title: 'Enable Completion Notifications',
        notifications_toggle_desc: 'When turned OFF, bottom-right completion popups are muted while subtle sidebar indicators remain active.',
        notifications_status_on: 'Status: ON — Notifications appear when a session finishes.',
        notifications_status_off: 'Status: OFF — Completion notification popups are muted.',
        notifications_toast_on: 'Session completion notifications ENABLED',
        notifications_toast_off: 'Session completion notifications DISABLED',
        paste_as_text_btn: 'Paste as text',
        click_for_paste_hint: 'Click · Paste option',
        pasted_converted_toast: 'Converted to direct text mode',
        settings_nav_group: 'Settings',
        settings_projects_group: 'Projects',
        tab_general: 'General',
        tab_application: 'Application',
        tab_appearance: 'Appearance',
        tab_models: 'Models & API Keys',
        tab_skills: 'Skills & Rules',
        tab_account: 'Account & Sync',
        tab_storage: 'Storage',
        tab_browsers: 'Browsers',
        tab_endpoints: 'Server Endpoints',
        google_logout_tooltip: 'Sign out of Google Account',
        badge_free_quota: 'Free / High-Quota',
        badge_web_brain: 'Web Brain',
        badge_new: 'New',
        mcp_sec_title: 'Gemini MCP (Web Brain & Local Engine)',
        mcp_sec_sub: 'Connect Gemini Web as your AI brain via ShiroHaru built-in MCP server (automatic random port & bundled Cloudflare tunnel), while chat and tool execution stay in ShiroHaru.',
        mcp_toggle_title: 'Enable Gemini MCP (Automatic Default Mode)',
        mcp_toggle_desc: 'Disabled until you turn it on. When enabled, ShiroHaru starts an MCP server on a random local port, opens the bundled Cloudflare tunnel, adds Gemini MCP right below Gemini Auto, and displays connection status in Account. Copy the MCP Link and paste it into Gemini Web as a connector.',
        mcp_port_lbl: 'Local Port (Random):',
        mcp_tunnel_lbl: 'Tunnel:',
        mcp_pin_lbl: 'OAuth PIN:',
        mcp_link_label: 'MCP Link Ready to Paste into Gemini Web (Connectors / Custom MCP)',
        mcp_link_placeholder: 'Generating public MCP tunnel link...',
        mcp_copy_link: 'Copy Link',
        mcp_copy_pin: 'Copy PIN',
        mcp_open_gemini: 'Open Gemini Web',
        mcp_regen_tunnel: 'Regenerate Tunnel',
        mcp_use_model: 'Use Gemini MCP Model',
        mcp_public_ip_lbl: 'Public IP:',
        mcp_bridge_lbl: 'MCP Bridge:',
        mcp_refresh_status: 'Refresh IP & Status',
        stg_title: 'Managed Agent Storage & Auto-Cleanup',
        stg_sub: 'Temporary files, session brain notes, and chat attachments are cleaned automatically when no longer needed. Project and pinned files are never touched.',
        stg_cat_temp: 'Temp & Downloads',
        stg_cat_brain: 'Session Brain Files',
        stg_cat_att: 'Chat Attachments',
        stg_cat_trash: 'Trash (Grace Period)',
        stg_btn_clear_temp: 'Clear Temp Now',
        stg_btn_empty_trash: 'Empty Trash',
        stg_btn_clear_all: 'Clear All Agent Data',
        stg_rules_title: 'Retention & Quota Rules',
        stg_autoclean_title: 'Auto-Clean Temporary Agent Data',
        stg_autoclean_desc: 'Automatically purge ephemeral files after tasks and compact idle session brain files.',
        stg_grace_lbl: 'Trash Grace Period (hours)',
        stg_idle_lbl: 'Session Idle Timeout (min)',
        stg_temp_quota_lbl: 'Temp Quota (MB)',
        stg_att_quota_lbl: 'Attachments Quota (MB)',
        stg_lowdisk_lbl: 'Aggressive Low-Disk Threshold (GB)',
        br_detected_title: 'Detected PC Browsers',
        br_detected_sub: 'ShiroHaru defaults to its built-in browser. Named PC browsers are used only when you explicitly request them.',
        br_rescan_btn: 'Re-scan',
        br_scanning: 'Scanning installed browsers...',
        br_controls_title: 'Browser Target & Safety Controls',
        br_default_lbl: 'Default Target',
        br_opt_embedded: 'ShiroHaru Built-in Browser (Default)',
        br_opt_system: 'System PC Browser',
        br_profile_lbl: 'System Browser Profile Mode',
        br_prof_isolated: 'Isolated Agent Profile (Safest)',
        br_prof_clone: 'Cloned Profile',
        br_prof_real: 'Real User Profile (Requires Critical Approval)',
        br_allow_sys_title: 'Allow Agent to Use System Browsers',
        br_allow_sys_desc: 'Permits launching detected PC browsers when explicitly requested by name.',
        br_keep_login_title: 'Keep Isolated Agent Logins',
        br_keep_login_desc: 'Pin the isolated agent browser profile so auto-cleanup keeps logins.',
        br_adblock_title: 'Ad & Tracker Network Blocker (Agent Tabs)',
        br_adblock_desc: 'Blocks common ad networks, pop-unders, and unsafe executable downloads in agent-controlled tabs.',
        br_copyright_notice: 'Notice: Web downloads initiated through ShiroHaru are user-directed. You are responsible for respecting copyright laws and website terms of service.'
    }
};

function t(key) {
    const dict = SHIRO_I18N[currentLang] || SHIRO_I18N.id;
    return dict[key] || SHIRO_I18N.id[key] || key;
}

function applyI18nToDOM() {
    document.documentElement.lang = currentLang;
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (key && SHIRO_I18N[currentLang] && SHIRO_I18N[currentLang][key]) {
            el.textContent = SHIRO_I18N[currentLang][key];
        }
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        if (key && SHIRO_I18N[currentLang] && SHIRO_I18N[currentLang][key]) {
            el.placeholder = SHIRO_I18N[currentLang][key];
        }
    });
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
        const key = el.getAttribute('data-i18n-title');
        if (key && SHIRO_I18N[currentLang] && SHIRO_I18N[currentLang][key]) {
            el.title = SHIRO_I18N[currentLang][key];
        }
    });

    const navLangCode = document.getElementById('nav-lang-code');
    if (navLangCode) {
        navLangCode.textContent = currentLang.toUpperCase();
    }

    document.querySelectorAll('.lang-btn-id').forEach(btn => btn.classList.toggle('active', currentLang === 'id'));
    document.querySelectorAll('.lang-btn-en').forEach(btn => btn.classList.toggle('active', currentLang === 'en'));

    updateTrainingBannerUI(enableTrainingLogging);
    updateRoleplayModeUI(roleplayEnabled);
    updateNotificationsModeUI(notificationsEnabled);
    updateMemoryCount();
    renderPinnedDrawer();
    renderAttachmentPreviewBars();
    renderQueuedMessagesPanel();
    if (typeof refreshActiveSettingsHeader === 'function') refreshActiveSettingsHeader();
    if (typeof lastQuotaSnapshot !== 'undefined' && lastQuotaSnapshot && typeof updateUsagePopoverUI === 'function') {
        updateUsagePopoverUI(lastQuotaSnapshot);
    }
}

async function setUILanguage(lang, syncBackend = true) {
    if (lang !== 'id' && lang !== 'en') return;
    currentLang = lang;
    currentUILang = lang;
    try {
        localStorage.setItem('shiro_lang', lang);
    } catch (e) {}
    applyI18nToDOM();
    if (syncBackend) {
        try {
            await fetch('/api/settings/privacy', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ui_language: lang })
            });
        } catch (e) {}
        showToast(lang === 'en' ? 'UI Language switched to English (EN)' : 'Bahasa UI diubah ke Bahasa Indonesia (ID)');
    }
}

function toggleQuickLanguage() {
    const nextLang = currentLang === 'id' ? 'en' : 'id';
    setUILanguage(nextLang, true);
}

function updateTrainingBannerUI(enabled) {
    enableTrainingLogging = Boolean(enabled);
    const t1 = document.getElementById('training-logging-toggle');
    const t2 = document.getElementById('training-logging-toggle-quick');
    if (t1) t1.checked = enableTrainingLogging;
    if (t2) t2.checked = enableTrainingLogging;

    const banner = document.getElementById('training-mode-banner');
    const icon = document.getElementById('training-mode-icon');
    const text = document.getElementById('training-mode-status-text');
    if (banner) {
        banner.classList.toggle('mode-on', enableTrainingLogging);
        banner.classList.toggle('mode-off', !enableTrainingLogging);
    }
    if (icon) {
        icon.className = enableTrainingLogging ? 'ph ph-check-circle' : 'ph ph-lock-key';
    }
    if (text) {
        text.setAttribute('data-i18n', enableTrainingLogging ? 'training_status_on' : 'training_status_off');
        text.textContent = t(enableTrainingLogging ? 'training_status_on' : 'training_status_off');
    }
}

async function toggleTrainingLogging(enabled) {
    updateTrainingBannerUI(enabled);
    try {
        const res = await fetch('/api/settings/privacy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enable_training_logging: Boolean(enabled) })
        });
        const data = await res.json();
        if (data.success) {
            updateTrainingBannerUI(data.enable_training_logging);
            showToast(data.enable_training_logging ? t('training_toast_on') : t('training_toast_off'));
        }
    } catch (e) {
        console.error('Failed to update training logging setting:', e);
    }
}

function updateRoleplayModeUI(enabled) {
    roleplayEnabled = Boolean(enabled);
    const toggle = document.getElementById('roleplay-enabled-toggle');
    if (toggle) toggle.checked = roleplayEnabled;

    const banner = document.getElementById('roleplay-mode-banner');
    const icon = document.getElementById('roleplay-mode-icon');
    const text = document.getElementById('roleplay-mode-status-text');
    if (banner) {
        banner.classList.toggle('mode-on', roleplayEnabled);
        banner.classList.toggle('mode-off', !roleplayEnabled);
    }
    if (icon) {
        icon.className = roleplayEnabled ? 'ph ph-sparkle' : 'ph ph-terminal-window';
    }
    if (text) {
        text.setAttribute('data-i18n', roleplayEnabled ? 'roleplay_status_on' : 'roleplay_status_off');
        text.textContent = t(roleplayEnabled ? 'roleplay_status_on' : 'roleplay_status_off');
    }
    if (!roleplayEnabled && typeof triggerTimer !== 'undefined') {
        clearTimeout(triggerTimer);
        triggerTimer = null;
    }
}

async function toggleRoleplayMode(enabled) {
    updateRoleplayModeUI(enabled);
    try {
        const res = await fetch('/api/settings/privacy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roleplay_enabled: Boolean(enabled) })
        });
        const data = await res.json();
        if (data.success && typeof data.roleplay_enabled === 'boolean') {
            updateRoleplayModeUI(data.roleplay_enabled);
            showToast(data.roleplay_enabled ? t('roleplay_toast_on') : t('roleplay_toast_off'));
        }
    } catch (e) {
        console.error('Failed to update roleplay setting:', e);
    }
}

function updateNotificationsModeUI(enabled) {
    notificationsEnabled = Boolean(enabled);
    try {
        localStorage.setItem('shiro_notifications_enabled', notificationsEnabled ? 'true' : 'false');
    } catch (_) {}
    const toggle = document.getElementById('notifications-enabled-toggle');
    if (toggle) toggle.checked = notificationsEnabled;

    const banner = document.getElementById('notifications-mode-banner');
    const icon = document.getElementById('notifications-mode-icon');
    const text = document.getElementById('notifications-mode-status-text');
    if (banner) {
        banner.classList.toggle('mode-on', notificationsEnabled);
        banner.classList.toggle('mode-off', !notificationsEnabled);
    }
    if (icon) {
        icon.className = notificationsEnabled ? 'ph ph-bell-ringing' : 'ph ph-bell-slash';
    }
    if (text) {
        text.setAttribute('data-i18n', notificationsEnabled ? 'notifications_status_on' : 'notifications_status_off');
        text.textContent = t(notificationsEnabled ? 'notifications_status_on' : 'notifications_status_off');
    }
    if (!notificationsEnabled) {
        const stack = document.getElementById('toast-stack');
        if (stack) {
            stack.querySelectorAll('.toast-session-notif').forEach(node => _dismissToastEl(node));
        }
    }
}

async function toggleNotificationsEnabled(enabled) {
    updateNotificationsModeUI(enabled);
    try {
        const res = await fetch('/api/settings/privacy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notifications_enabled: Boolean(enabled) })
        });
        const data = await res.json();
        if (data.success && typeof data.notifications_enabled === 'boolean') {
            updateNotificationsModeUI(data.notifications_enabled);
            showToast(data.notifications_enabled ? t('notifications_toast_on') : t('notifications_toast_off'));
        }
    } catch (e) {
        console.error('Failed to update notifications setting:', e);
    }
}

async function loadPrivacySettings() {
    try {
        const res = await fetch('/api/settings/privacy');
        if (!res.ok) return;
        const data = await res.json();
        if (typeof data.enable_training_logging === 'boolean') {
            updateTrainingBannerUI(data.enable_training_logging);
        }
        if (typeof data.roleplay_enabled === 'boolean') {
            updateRoleplayModeUI(data.roleplay_enabled);
        }
        if (typeof data.notifications_enabled === 'boolean') {
            updateNotificationsModeUI(data.notifications_enabled);
        } else {
            updateNotificationsModeUI(notificationsEnabled);
        }
        const savedLocalLang = localStorage.getItem('shiro_lang');
        if (!savedLocalLang && data.ui_language && (data.ui_language === 'id' || data.ui_language === 'en')) {
            setUILanguage(data.ui_language, false);
        } else {
            applyI18nToDOM();
        }
    } catch (e) {
        console.error('Error loading privacy settings:', e);
    }
}

// Smart Auto-Scroll State & Controls (ChatGPT-Style)
const scrollBottomBtn = document.getElementById('scroll-bottom-btn');
let isUserScrolledUp = false;
let isProgrammaticScroll = false;

function scrollToBottom(force = false, smooth = true) {
    if (!chatViewport) return;
    if (force) {
        isUserScrolledUp = false;
    }
    if (isUserScrolledUp && !force) {
        return;
    }
    isProgrammaticScroll = true;
    if (smooth) {
        chatViewport.scrollTo({
            top: chatViewport.scrollHeight,
            behavior: 'smooth'
        });
    } else {
        chatViewport.scrollTop = chatViewport.scrollHeight;
    }
}

function updateScrollBottomBtnVisibility() {
    if (!chatViewport || !scrollBottomBtn) return;
    const dist = chatViewport.scrollHeight - chatViewport.scrollTop - chatViewport.clientHeight;
    const shouldShow = dist > 70;
    scrollBottomBtn.classList.toggle('hidden', !shouldShow);
    if (shouldShow && isActiveSessionGenerating()) {
        scrollBottomBtn.classList.add('is-streaming');
    } else if (scrollBottomBtn) {
        scrollBottomBtn.classList.remove('is-streaming');
    }
}

if (chatViewport) {
    // Wheel scroll: jika scroll ke atas, langsung lock userScrolledUp agar streaming tidak menarik layar ke bawah
    chatViewport.addEventListener('wheel', (e) => {
        if (e.deltaY < 0) {
            isUserScrolledUp = true;
            if (scrollBottomBtn) {
                scrollBottomBtn.classList.remove('hidden');
                if (isActiveSessionGenerating()) scrollBottomBtn.classList.add('is-streaming');
            }
        } else if (e.deltaY > 0) {
            const dist = chatViewport.scrollHeight - chatViewport.scrollTop - chatViewport.clientHeight;
            if (dist <= 30) {
                isUserScrolledUp = false;
                if (scrollBottomBtn) {
                    scrollBottomBtn.classList.add('hidden');
                    scrollBottomBtn.classList.remove('is-streaming');
                }
            }
        }
    }, { passive: true });

    // Touch scroll (Android / iOS)
    chatViewport.addEventListener('touchmove', () => {
        const dist = chatViewport.scrollHeight - chatViewport.scrollTop - chatViewport.clientHeight;
        if (dist > 70) {
            isUserScrolledUp = true;
        } else if (dist <= 30) {
            isUserScrolledUp = false;
        }
        updateScrollBottomBtnVisibility();
    }, { passive: true });

    // Scroll event umum (drag scrollbar / key navigation)
    chatViewport.addEventListener('scroll', () => {
        if (isProgrammaticScroll) {
            isProgrammaticScroll = false;
            return;
        }
        const dist = chatViewport.scrollHeight - chatViewport.scrollTop - chatViewport.clientHeight;
        if (dist > 70) {
            isUserScrolledUp = true;
        } else if (dist <= 30) {
            isUserScrolledUp = false;
        }
        updateScrollBottomBtnVisibility();
    }, { passive: true });
}

if (scrollBottomBtn) {
    scrollBottomBtn.addEventListener('click', () => {
        isUserScrolledUp = false;
        scrollBottomBtn.classList.add('hidden');
        scrollBottomBtn.classList.remove('is-streaming');
        scrollToBottom(true, true);
    });
}

function getCurrentTime() {
    const now = new Date();
    return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// Inisialisasi Mermaid.js
if (typeof mermaid !== 'undefined') {
    try {
        mermaid.initialize({
            startOnLoad: false,
            theme: 'dark',
            securityLevel: 'loose',
            themeVariables: {
                darkMode: true,
                background: '#17181b',
                primaryColor: '#1f2125',
                primaryTextColor: '#ececef',
                primaryBorderColor: '#434750',
                lineColor: '#9ea2ad',
                secondaryColor: '#23252a',
                tertiaryColor: '#17181b'
            }
        });
    } catch (e) {
        console.warn('[Mermaid Init Warning]:', e);
    }
}

function applyMermaidTheme() {
    if (typeof mermaid === 'undefined') return;
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    const light = window.ShiroTheme ? window.ShiroTheme.isLight(v('--bg-base') || '#121315') : false;
    try {
        mermaid.initialize({
            startOnLoad: false,
            theme: light ? 'default' : 'dark',
            securityLevel: 'loose',
            themeVariables: {
                darkMode: !light,
                background: v('--bg-surface'),
                primaryColor: v('--bg-elevated'),
                primaryTextColor: v('--text-primary'),
                primaryBorderColor: v('--border-hover'),
                lineColor: v('--text-secondary'),
                secondaryColor: v('--border-default'),
                tertiaryColor: v('--bg-surface')
            }
        });
    } catch (e) {
        console.warn('[Mermaid Theme Warning]:', e);
    }
}

let mermaidCounter = 0;

function looksLikeCodeFilename(cand) {
    if (!cand) return false;
    const cleaned = String(cand).trim().replace(/^[`"'\(\[]+|[`"'\)\],.;:]+$/g, '');
    if (!cleaned || cleaned.startsWith('http://') || cleaned.startsWith('https://')) return false;
    const base = cleaned.split(/[\/\\]/).pop();
    if (!base) return false;
    if (base === 'Dockerfile' || base === 'Makefile' || base.startsWith('.env')) return true;
    if (!base.includes('.')) return false;
    const ext = base.split('.').pop().toLowerCase();
    if (['com', 'org', 'net', 'io', 'id', 'ai', 'dev'].includes(ext) && !cleaned.includes('/')) return false;
    if (/^\d+$/.test(ext)) return false;
    return ext.length >= 1 && ext.length <= 12 && base.length <= 120;
}

function sanitizeDownloadFilename(name) {
    return String(name || '')
        .trim()
        .replace(/^[`"']+|[`"']+$/g, '')
        .split(/[\/\\]/)
        .pop()
        .replace(/[<>:"|?*]/g, '');
}

function extractFilenameForCodeBlock(fenceInfo, precedingText, rawCode) {
    const info = (fenceInfo || '').trim();
    let cleanLang = '';
    let detectedFile = '';

    // 1. Cek fence header (mis. ```python:login.app, ```login.app, ```html filename="index.html")
    const attrM = info.match(/(?:filename|file|title|name)\s*=\s*["']?([^\s"']+)["']?/i);
    if (attrM && looksLikeCodeFilename(attrM[1])) {
        detectedFile = attrM[1].trim();
        const firstTok = info.split(/\s+/)[0].split(':')[0].toLowerCase();
        cleanLang = firstTok.includes('.') ? '' : firstTok;
    } else if (info.includes(':')) {
        const idxCol = info.indexOf(':');
        const left = info.slice(0, idxCol).trim().toLowerCase();
        const right = info.slice(idxCol + 1).trim();
        if (looksLikeCodeFilename(right)) {
            detectedFile = right;
            cleanLang = left;
        }
    } else if (info) {
        const parts = info.split(/\s+/);
        if (looksLikeCodeFilename(parts[0])) {
            detectedFile = parts[0].trim();
            cleanLang = parts[0].includes('.') ? parts[0].split('.').pop().toLowerCase() : '';
        } else {
            cleanLang = parts[0].toLowerCase();
            if (parts[1] && looksLikeCodeFilename(parts[1])) {
                detectedFile = parts[1].trim();
            }
        }
    }

    // 2. Cek 4 baris teks tepat di atas blok kode (mis. ### File: login.app, `login.app`, **login.app**)
    if (!detectedFile && precedingText) {
        const prevLines = precedingText.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(-4);
        for (let i = prevLines.length - 1; i >= 0; i--) {
            const line = prevLines[i];
            const mExplicit = line.match(/(?:SHIRO_FILE|filename|file|berkas|simpan\s+sebagai|save\s+as|nama\s+file)\s*[:=]\s*`?([A-Za-z0-9_.\-\/\\]+)`?/i);
            if (mExplicit && looksLikeCodeFilename(mExplicit[1])) {
                detectedFile = mExplicit[1].trim();
                break;
            }
            const mBacktick = line.match(/`([A-Za-z0-9_.\-\/\\]+?\.[A-Za-z0-9]{1,12}|Dockerfile|Makefile|\.env(?:\.[A-Za-z0-9_]+)?)`/);
            if (mBacktick && looksLikeCodeFilename(mBacktick[1])) {
                detectedFile = mBacktick[1].trim();
                break;
            }
            const mHeading = line.match(/^(?:#{1,6}\s*|(?:\d+[\.\)]\s*)?(?:\*\*|__)?(?:File\s*\d*\s*[:\-]?\s*)?)([A-Za-z0-9_.\-\/\\]+?\.[A-Za-z0-9]{1,12})(?:\*\*|__)?\s*:?\s*$/i);
            if (mHeading && looksLikeCodeFilename(mHeading[1])) {
                detectedFile = mHeading[1].trim();
                break;
            }
        }
    }

    // 3. Cek komentar 5 baris pertama di dalam isi kode
    if (!detectedFile && rawCode) {
        const firstLines = rawCode.split('\n').slice(0, 5).join('\n');
        const fnMatch = firstLines.match(/(?:SHIRO_FILE|filename|file|nama\s+berkas|name)\s*[:=]\s*([a-zA-Z0-9_\-\.\/\\]+)/i)
                     || firstLines.match(/^(?:(?:\/\/|#|<!--|\/\*|--)\s*)([a-zA-Z0-9_\-\/\\]+\.[a-zA-Z0-9]{1,12})(?:\s*(?:-->|\*\/))?\s*$/m);
        if (fnMatch && fnMatch[1] && looksLikeCodeFilename(fnMatch[1])) {
            detectedFile = fnMatch[1].trim();
        }
    }

    return {
        lang: cleanLang,
        filename: detectedFile ? sanitizeDownloadFilename(detectedFile) : ''
    };
}

function isDownloadableCodeBlock(cleanLang, detectedFilename, rawCode) {
    if (detectedFilename) return true;
    const trimmed = String(rawCode || '').trim();
    if (!trimmed) return false;
    const nonEmptyLines = trimmed.split(/\r?\n/).filter(ln => ln.trim().length > 0);
    const langLow = String(cleanLang || '').toLowerCase();
    // Jangan tampilkan tombol Unduh untuk perintah terminal 1 baris tanpa nama berkas eksplisit (mis. "shutdown /a")
    if (nonEmptyLines.length <= 1 && (!langLow || ['bash', 'sh', 'shell', 'zsh', 'bat', 'cmd', 'ps1', 'powershell', 'text', 'plaintext'].includes(langLow))) {
        return false;
    }
    if (nonEmptyLines.length <= 1 && trimmed.length < 72) {
        return false;
    }
    return true;
}

function renderDiffCodeHTML(rawCode) {
    const lines = String(rawCode || '').split(/\r?\n/);
    let oldLine = 1;
    let newLine = 1;
    const rows = lines.map((line) => {
        const esc = escapeHtml(line);
        if (line.startsWith('@@')) {
            const m = line.match(/@@\s*-(\d+)(?:,\d+)?\s*\+(\d+)(?:,\d+)?\s*@@/);
            if (m) {
                oldLine = parseInt(m[1], 10);
                newLine = parseInt(m[2], 10);
            }
            return `<div class="diff-line diff-line-hunk"><span class="diff-gutter"></span><span class="diff-gutter"></span><span>${esc}</span></div>`;
        }
        if (line.startsWith('+') && !line.startsWith('+++')) {
            const gNew = newLine++;
            return `<div class="diff-line diff-line-add"><span class="diff-gutter"></span><span class="diff-gutter">${gNew}</span><span>${esc}</span></div>`;
        }
        if (line.startsWith('-') && !line.startsWith('---')) {
            const gOld = oldLine++;
            return `<div class="diff-line diff-line-del"><span class="diff-gutter">${gOld}</span><span class="diff-gutter"></span><span>${esc}</span></div>`;
        }
        const gOld = oldLine++;
        const gNew = newLine++;
        return `<div class="diff-line"><span class="diff-gutter">${gOld}</span><span class="diff-gutter">${gNew}</span><span>${esc}</span></div>`;
    }).join('');
    return `<pre class="md-diff-pre"><code class="language-diff nohighlight">${rows}</code></pre>`;
}

function isSafeMarkdownUrl(rawUrl) {
    const u = String(rawUrl || '').trim();
    if (!u) return false;
    if (/^(?:javascript|data|vbscript):/i.test(u)) return false;
    return /^(?:https?:\/\/|\/|#)/i.test(u);
}

function resolveDisplayImageUrl(rawUrl) {
    const u = String(rawUrl || '').trim();
    if (!u) return '';
    if (u.startsWith('data:') || u.startsWith('/api/') || u.startsWith('/uploads/') || u.startsWith('/images/') || u.startsWith('/static/')) {
        return u;
    }
    if (/^https?:\/\//i.test(u)) {
        return `/api/image-proxy?url=${encodeURIComponent(u)}`;
    }
    return u;
}

function copyInlineSymbol(el) {
    if (!el) return;
    const txt = el.getAttribute('data-copy') || el.textContent || '';
    if (!txt) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => {
            if (typeof showToast === 'function') {
                showToast((currentLang === 'en' ? 'Copied: ' : 'Disalin: ') + txt);
            }
        }).catch(() => {});
    }
}

function renderKatexMath(tex, displayMode) {
    const raw = String(tex || '').trim();
    if (!raw) return '';
    if (typeof katex !== 'undefined' && typeof katex.renderToString === 'function') {
        try {
            return katex.renderToString(raw, {
                displayMode: Boolean(displayMode),
                throwOnError: false,
                strict: false,
            });
        } catch (_) {}
    }
    return displayMode
        ? `<div class="md-math-block md-math-block-raw">${escapeHtml(raw)}</div>`
        : `<code class="md-math-inline-raw">${escapeHtml(raw)}</code>`;
}

function renderInlineMarkdown(rawText) {
    if (!rawText) return '';
    let txt = escapeHtml(rawText);

    // 1. Lindungi inline code & inline math lebih dulu agar formatter * / ~ / _ tidak menyentuh isinya
    const inlineSlots = [];
    const stashSlot = (html) => {
        const key = `\u0001SHIROINL${inlineSlots.length}\u0002`;
        inlineSlots.push(html);
        return key;
    };

    txt = txt.replace(/`([^`\n]+)`/g, (_, innerEscaped) => {
        const looksLikePathOrFile = /^(?:[A-Za-z0-9_.\-\/\\]+\.[A-Za-z0-9]{1,10}(?::\d+)?|(?:src|app|shiro|static|templates)\/[^\s]+)$/.test(innerEscaped);
        if (looksLikePathOrFile) {
            return stashSlot(`<button type="button" class="md-file-pill" data-copy="${innerEscaped}" onclick="openFileOrCopyPill(this, event)" oncontextmenu="copyInlineSymbol(this); return false;" title="Buka ${innerEscaped}"><i class="ph ph-file-code"></i><span>${innerEscaped}</span></button>`);
        }
        return stashSlot(`<code>${innerEscaped}</code>`);
    });

    // Inline math $...$ (hindari harga $100, path/variabel $USER/Pictures, JSON, atau teks panjang)
    txt = txt.replace(/\$([^\s$][^$\n]{0,140}?[^\s$]|[^\s$\d])\$/g, (full, mathExprEsc) => {
        if (
            /&quot;|"|\\{1,2}|[{}]|":|",|\b(?:USER|HOME|PATH|env:|USERPROFILE|DESKTOP|DOWNLOADS|PICTURES|DOCUMENTS)\b|\/(?:Pictures|Downloads|Desktop|Documents|Videos|Music)\b/i.test(mathExprEsc)
        ) {
            return full;
        }
        const rawTex = mathExprEsc.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'");
        return stashSlot(renderKatexMath(rawTex, false));
    });

    // 2. Gambar ![alt](url) (hanya skema aman, lewat proxy Mozilla untuk URL eksternal anti-hotlink)
    txt = txt.replace(/!\[([^\]]*)\]\(([^\s)]+)\)/g, (m, alt, rawUrl) => {
        const cleanUrl = rawUrl.replace(/[.,;!?)]+$/, '');
        if (!isSafeMarkdownUrl(cleanUrl)) return escapeHtml(alt || '');
        const displayUrl = resolveDisplayImageUrl(cleanUrl);
        const safeDisplayUrl = escapeHtml(displayUrl);
        const safeRawUrl = escapeHtml(cleanUrl);
        const safeAlt = (alt || 'Gambar').replace(/"/g, '&quot;');
        const jsUrl = displayUrl.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        return stashSlot(`<div class="chat-inline-img-wrap" onclick="openImageLightbox('${jsUrl}', '${safeAlt}')" title="Klik untuk melihat pratinjau penuh"><img src="${safeDisplayUrl}" data-raw-src="${safeRawUrl}" alt="${safeAlt}" class="chat-img-attachment" loading="lazy" onerror="if(this.dataset.rawSrc && this.src !== this.dataset.rawSrc){this.src=this.dataset.rawSrc;}else{this.outerHTML='<span class=\\'md-img-fallback\\'><i class=\\'ph ph-image-broken\\'></i> ${safeAlt}</span>';}"></div>`);
    });

    // 3. Tautan [label](url) — blokir skema berbahaya (javascript:, data:, vbscript:)
    txt = txt.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, rawUrl) => {
        const cleanUrl = rawUrl.replace(/[.,;!?)]+$/, '');
        if (!isSafeMarkdownUrl(cleanUrl)) {
            return label;
        }
        if (/^\d{1,3}$/.test(label.trim())) {
            return stashSlot(`<a href="${cleanUrl}" target="_blank" rel="noopener noreferrer" class="md-citation-pill" title="Sumber: ${cleanUrl}">${label}</a>`);
        }
        return stashSlot(`<a href="${cleanUrl}" target="_blank" rel="noopener noreferrer" class="chat-link" title="Buka: ${cleanUrl}">${label}</a>`);
    });

    // 4. Autolink URL polos
    txt = txt.replace(/(https?:\/\/[^\s<>"']+)/g, (match) => {
        const cleanUrl = match.replace(/[.,;!?)]+$/, '');
        const trailing = match.slice(cleanUrl.length);
        return stashSlot(`<a href="${cleanUrl}" target="_blank" rel="noopener noreferrer" class="chat-link" title="Buka: ${cleanUrl}">${cleanUrl}</a>`) + trailing;
    });

    // 5. Formatting tebal, coret, miring
    txt = txt.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    txt = txt.replace(/__(.+?)__/g, '<strong>$1</strong>');
    txt = txt.replace(/~~(.+?)~~/g, '<del>$1</del>');
    txt = txt.replace(/(^|[^\w/])\*([^*\n]+?)\*(?![\w/])/g, '$1<em>$2</em>');

    for (let i = 0; i < inlineSlots.length; i++) {
        txt = txt.replace(`\u0001SHIROINL${i}\u0002`, () => inlineSlots[i]);
    }
    return txt;
}

function splitMarkdownTableCells(rowStr) {
    let s = String(rowStr || '').trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    const cells = [];
    let cur = '';
    let inBacktick = false;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '`' && s[i - 1] !== '\\') {
            inBacktick = !inBacktick;
            cur += ch;
        } else if (ch === '\\' && s[i + 1] === '|') {
            cur += '|';
            i++;
        } else if (ch === '|' && !inBacktick) {
            cells.push(cur.trim());
            cur = '';
        } else {
            cur += ch;
        }
    }
    cells.push(cur.trim());
    return cells;
}

function isGfmTableSeparatorLine(line) {
    const t = String(line || '').trim();
    if (!t.includes('-')) return false;
    const cells = splitMarkdownTableCells(t);
    return cells.length >= 1 && cells.every(c => /^:?-{2,}:?$/.test(c.replace(/\s+/g, '')));
}

function renderGfmTableHTML(headerLine, sepLine, bodyLines) {
    const headers = splitMarkdownTableCells(headerLine);
    const sepCells = splitMarkdownTableCells(sepLine);
    const aligns = headers.map((_, idx) => {
        const sc = (sepCells[idx] || '').trim();
        if (sc.startsWith(':') && sc.endsWith(':')) return 'center';
        if (sc.endsWith(':')) return 'right';
        return 'left';
    });

    const thHTML = headers.map((h, i) => `<th style="text-align:${aligns[i]}">${renderInlineMarkdown(h)}</th>`).join('');
    const bodyHTML = bodyLines.map((rowLn) => {
        const cols = splitMarkdownTableCells(rowLn);
        const tds = headers.map((_, i) => `<td style="text-align:${aligns[i]}">${renderInlineMarkdown(cols[i] || '')}</td>`).join('');
        return `<tr>${tds}</tr>`;
    }).join('');

    return `<div class="md-table-wrap"><table class="md-table"><thead><tr>${thHTML}</tr></thead><tbody>${bodyHTML}</tbody></table></div>`;
}

function renderCalloutOrQuoteHTML(quoteLines) {
    if (!quoteLines.length) return '';
    const first = quoteLines[0].trim();
    const mCall = first.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
    if (mCall) {
        const kind = mCall[1].toUpperCase();
        const kindCls = kind.toLowerCase();
        const iconMap = {
            NOTE: 'ph-info',
            TIP: 'ph-lightbulb',
            IMPORTANT: 'ph-sparkle',
            WARNING: 'ph-warning',
            CAUTION: 'ph-warning-octagon'
        };
        const restLines = [];
        if (mCall[2]) restLines.push(mCall[2]);
        for (let i = 1; i < quoteLines.length; i++) restLines.push(quoteLines[i]);
        const bodyHtml = restLines.map(ln => ln.trim() ? renderInlineMarkdown(ln) : '').filter(Boolean).join('<br>');
        return `<div class="md-callout callout-${kindCls}"><div class="md-callout-head"><i class="ph-fill ${iconMap[kind] || 'ph-info'}"></i><span>${kind}</span></div><div class="md-callout-body">${bodyHtml}</div></div>`;
    }
    const innerHtml = quoteLines.map(ln => renderInlineMarkdown(ln)).join('<br>');
    return `<blockquote class="md-quote">${innerHtml}</blockquote>`;
}

function renderListBlockHTML(listLines) {
    if (!listLines.length) return '';
    let doneTasks = 0;
    let totalTasks = 0;
    const parsedItems = listLines.map((raw) => {
        const m = raw.match(/^(\s*)([-*+]|\d+[\.\)])\s+(.*)$/);
        if (!m) return null;
        const indent = m[1].replace(/\t/g, '  ').length;
        const ordered = /^\d/.test(m[2]);
        let content = m[3];
        let isTask = false;
        let checked = false;
        const mTask = content.match(/^\[([ xX])\]\s*(.*)$/);
        if (mTask) {
            isTask = true;
            checked = mTask[1].toLowerCase() === 'x';
            totalTasks++;
            if (checked) doneTasks++;
            content = mTask[2];
        }
        return { indent, ordered, content, isTask, checked };
    }).filter(Boolean);

    if (!parsedItems.length) return '';

    const buildTree = (startIdx, minIndent) => {
        const first = parsedItems[startIdx];
        const tag = first.ordered ? 'ol' : 'ul';
        const isTaskList = parsedItems.some(it => it.isTask && it.indent === first.indent);
        const cls = isTaskList ? 'md-list md-task-list' : 'md-list';
        let html = `<${tag} class="${cls}">`;
        let i = startIdx;
        while (i < parsedItems.length) {
            const it = parsedItems[i];
            if (it.indent < minIndent) break;
            if (it.indent > minIndent) {
                i++;
                continue;
            }
            if (it.ordered !== first.ordered && it.indent === minIndent) {
                break;
            }
            let liInner = it.isTask
                ? `<input type="checkbox" class="md-task-checkbox" disabled${it.checked ? ' checked' : ''}><span>${renderInlineMarkdown(it.content)}</span>`
                : renderInlineMarkdown(it.content);
            const liCls = it.isTask ? ' class="md-task-item"' : '';
            let nextIdx = i + 1;
            if (nextIdx < parsedItems.length && parsedItems[nextIdx].indent > it.indent) {
                const sub = buildTree(nextIdx, parsedItems[nextIdx].indent);
                liInner += sub.html;
                nextIdx = sub.nextIdx;
            }
            html += `<li${liCls}>${liInner}</li>`;
            i = nextIdx;
        }
        html += `</${tag}>`;
        return { html, nextIdx: i };
    };

    let out = '';
    if (totalTasks > 0) {
        const pct = Math.round((doneTasks / totalTasks) * 100);
        out += `<div class="md-task-progress"><span>${doneTasks}/${totalTasks}</span><span class="md-task-bar"><span class="md-task-bar-fill" style="width:${pct}%"></span></span></div>`;
    }
    let idx = 0;
    while (idx < parsedItems.length) {
        const res = buildTree(idx, parsedItems[idx].indent);
        out += res.html;
        idx = res.nextIdx > idx ? res.nextIdx : idx + 1;
    }
    return out;
}

// Parse message formatting: GFM + KaTeX + Callouts + Diff + Mermaid + XSS Sanitization (Antigravity-Style)
function parseMessageContent(text) {
    if (!text) return '';

    // Auto-heal unclosed display math agar streaming tidak merusak layout
    let normalizedText = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    const codeBlocks = [];

    const pushCodeBlock = (fenceInfo, rawCode, precedingSlice) => {
        const extractedMeta = extractFilenameForCodeBlock(fenceInfo, precedingSlice, rawCode);
        const cleanLang = extractedMeta.lang || '';
        const detectedFilename = extractedMeta.filename || '';
        const placeholder = `\u0001SHIROBLK${codeBlocks.length}\u0002`;

        if (cleanLang === 'mermaid') {
            const escapedCode = escapeHtml(rawCode);
            const mId = `mermaid_${Date.now()}_${++mermaidCounter}`;
            codeBlocks.push(`
                <div class="mermaid-container" id="${mId}">
                    <div class="mermaid-toolbar">
                        <span class="mermaid-badge"><i class="ph ph-tree-structure"></i> Diagram</span>
                        <button type="button" class="btn-toggle-mermaid-code" onclick="toggleMermaidCode(this)">
                            <i class="ph ph-code"></i> Lihat kode
                        </button>
                    </div>
                    <div class="mermaid-diagram-render" id="render_${mId}">
                        <pre class="mermaid-raw-source">${escapedCode}</pre>
                    </div>
                    <pre class="mermaid-raw-code hidden"><code>${escapedCode}</code></pre>
                </div>
            `);
        } else {
            const canDownload = isDownloadableCodeBlock(cleanLang, detectedFilename, rawCode);
            const displayLang = cleanLang || (detectedFilename.includes('.') ? detectedFilename.split('.').pop().toLowerCase() : 'kode');
            const langClass = cleanLang ? `language-${cleanLang}` : 'nohighlight';
            const headerLabelHTML = detectedFilename
                ? `<span class="code-filename-badge" title="${escapeHtml(detectedFilename)}">${escapeHtml(detectedFilename)}</span>${cleanLang && cleanLang !== detectedFilename.toLowerCase() ? `<span class="code-lang-sub">${escapeHtml(cleanLang)}</span>` : ''}`
                : `${escapeHtml(displayLang)}`;
            const dlBtnHTML = canDownload
                ? `<button type="button" class="btn-code-action btn-download-code" onclick="downloadCodeSnippet(this)" title="${t('download_code_tooltip')}" aria-label="Unduh Berkas Kode"><i class="ph ph-download-simple"></i> <span>${t('download_code')}</span></button>`
                : '';
            const codeInnerHTML = (cleanLang === 'diff')
                ? renderDiffCodeHTML(rawCode)
                : `<pre><code class="${langClass}">${escapeHtml(rawCode)}</code></pre>`;
            codeBlocks.push(`
                <div class="code-block-wrapper" data-lang="${escapeHtml(cleanLang || 'txt')}" data-filename="${escapeHtml(detectedFilename)}" data-downloadable="${canDownload ? 'true' : 'false'}">
                    <div class="code-block-header">
                        <span class="code-lang-label">${headerLabelHTML}</span>
                        <div class="code-block-actions">
                            ${dlBtnHTML}
                            <button type="button" class="btn-code-action btn-copy-code" onclick="copyCodeSnippet(this)" title="${t('copy_code_tooltip')}" aria-label="Salin Kode">
                                <i class="ph ph-copy"></i> <span>${t('copy_code')}</span>
                            </button>
                        </div>
                    </div>
                    ${codeInnerHTML}
                </div>
            `);
        }
        return placeholder;
    };

    // 1. Ekstrak Fenced Code Blocks secara line-by-line (mendukung nested fence ``` / ```` / ~~~ dan unclosed fence saat streaming)
    const rawLines = normalizedText.split('\n');
    const outLines = [];
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let fenceInfo = '';
    let fenceBuf = [];
    let fenceStartPreceding = '';

    for (let li = 0; li < rawLines.length; li++) {
        const line = rawLines[li];
        if (!inFence) {
            const mOpen = line.match(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/);
            if (mOpen) {
                const candidateChar = mOpen[1][0];
                const candidateInfo = (mOpen[2] || '').trim();
                // Backtick info string tidak boleh mengandung backtick (kecuali inline fence satu baris ```code```)
                const inlineCloseMatch = candidateChar === '`' ? line.match(/^ {0,3}(`{3,})([^`]+)\1\s*$/) : null;
                if (inlineCloseMatch) {
                    const preceding = outLines.slice(-8).join('\n').slice(-420);
                    outLines.push(pushCodeBlock('', inlineCloseMatch[2].trim(), preceding));
                    continue;
                }
                if (candidateChar === '~' || !candidateInfo.includes('`')) {
                    inFence = true;
                    fenceChar = candidateChar;
                    fenceLen = mOpen[1].length;
                    fenceInfo = candidateInfo;
                    fenceBuf = [];
                    fenceStartPreceding = outLines.slice(-8).join('\n').slice(-420);
                    continue;
                }
            }
            outLines.push(line);
        } else {
            const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
            if (closeRe.test(line)) {
                outLines.push(pushCodeBlock(fenceInfo, fenceBuf.join('\n').trim(), fenceStartPreceding));
                inFence = false;
                fenceChar = '';
                fenceLen = 0;
                fenceInfo = '';
                fenceBuf = [];
                fenceStartPreceding = '';
            } else {
                fenceBuf.push(line);
            }
        }
    }
    if (inFence) {
        outLines.push(pushCodeBlock(fenceInfo, fenceBuf.join('\n').trim(), fenceStartPreceding));
    }

    let content = outLines.join('\n');
    const mathFenceMatches = content.match(/\$\$/g);
    if (mathFenceMatches && mathFenceMatches.length % 2 === 1) {
        content += '\n$$';
    }

    // 1b. Ekstrak Display Math Blocks $$...$$
    content = content.replace(/\$\$([\s\S]+?)\$\$/g, (_, mathBody) => {
        const placeholder = `\u0001SHIROBLK${codeBlocks.length}\u0002`;
        codeBlocks.push(`<div class="md-math-block">${renderKatexMath(mathBody, true)}</div>`);
        return `\n${placeholder}\n`;
    });

    // 2. Block-Level Markdown Parser (Heading, HR, GFM Table, Callout/Blockquote, Nested List & Task List, Paragraph)
    const lines = content.split('\n');
    const htmlBlocks = [];
    let i = 0;
    const isListLine = (ln) => /^\s*(?:[-*+]|\d+[\.\)])\s+/.test(ln || '');

    while (i < lines.length) {
        const ln = lines[i];
        const trimmed = ln.trim();
        if (!trimmed) {
            i++;
            continue;
        }
        const mSlot = trimmed.match(/^\u0001SHIROBLK(\d+)\u0002$/);
        if (mSlot) {
            htmlBlocks.push(trimmed);
            i++;
            continue;
        }
        // Horizontal rule
        if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
            htmlBlocks.push('<hr class="md-hr">');
            i++;
            continue;
        }
        // Heading (# .. ######)
        const mHead = trimmed.match(/^(#{1,6})\s+(.+)$/);
        if (mHead) {
            const lvl = mHead[1].length;
            htmlBlocks.push(`<h${lvl} class="md-h${lvl}">${renderInlineMarkdown(mHead[2])}</h${lvl}>`);
            i++;
            continue;
        }
        // GFM Table
        if (trimmed.includes('|') && i + 1 < lines.length && isGfmTableSeparatorLine(lines[i + 1])) {
            const headerLine = trimmed;
            const sepLine = lines[i + 1].trim();
            i += 2;
            const bodyRows = [];
            while (i < lines.length) {
                const rowT = lines[i].trim();
                if (!rowT || !rowT.includes('|') || /^\u0001SHIROBLK\d+\u0002$/.test(rowT)) break;
                bodyRows.push(rowT);
                i++;
            }
            htmlBlocks.push(renderGfmTableHTML(headerLine, sepLine, bodyRows));
            continue;
        }
        // Blockquote / GitHub Callout (> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION])
        if (trimmed.startsWith('>')) {
            const qLines = [];
            while (i < lines.length && lines[i].trim().startsWith('>')) {
                qLines.push(lines[i].trim().replace(/^>\s?/, ''));
                i++;
            }
            htmlBlocks.push(renderCalloutOrQuoteHTML(qLines));
            continue;
        }
        // Lists & Task Lists
        if (isListLine(ln)) {
            const lLines = [];
            while (i < lines.length && isListLine(lines[i])) {
                lLines.push(lines[i]);
                i++;
            }
            htmlBlocks.push(renderListBlockHTML(lLines));
            continue;
        }
        // Paragraph (stops cleanly at block starters)
        const pLines = [];
        while (i < lines.length) {
            const cur = lines[i];
            const curT = cur.trim();
            if (!curT) break;
            if (/^\u0001SHIROBLK\d+\u0002$/.test(curT)) break;
            if (/^(?:---+|\*\*\*+|___+)$/.test(curT)) break;
            if (/^#{1,6}\s+/.test(curT)) break;
            if (curT.startsWith('>')) break;
            if (isListLine(cur)) break;
            if (curT.includes('|') && i + 1 < lines.length && isGfmTableSeparatorLine(lines[i + 1])) break;
            pLines.push(renderInlineMarkdown(cur));
            i++;
        }
        if (pLines.length) {
            htmlBlocks.push(`<p class="md-p">${pLines.join('<br>')}</p>`);
        }
    }

    let rendered = htmlBlocks.join('\n');

    // 3. Pulihkan blok kode, math, & diagram mermaid (callback agar karakter $&/$'/$`/$$ tidak merusak DOM)
    codeBlocks.forEach((blockHtml, idx) => {
        rendered = rendered.replace(`\u0001SHIROBLK${idx}\u0002`, () => blockHtml);
    });

    // 4. Sanitasi Anti-XSS Ketat via DOMPurify (izinkan data:image/*;base64,)
    if (typeof DOMPurify !== 'undefined') {
        try {
            rendered = DOMPurify.sanitize(rendered, {
                ADD_TAGS: ['svg', 'path', 'marker', 'g', 'rect', 'circle', 'line', 'polygon', 'text', 'tspan', 'style', 'defs', 'details', 'summary', 'hr', 'input', 'math', 'semantics', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'mfrac', 'mtable', 'mtr', 'mtd', 'annotation'],
                ADD_ATTR: ['target', 'rel', 'onclick', 'data-*', 'data-filename', 'data-lang', 'data-downloadable', 'data-copy', 'download', 'class', 'id', 'd', 'fill', 'stroke', 'viewBox', 'width', 'height', 'style', 'title', 'type', 'disabled', 'checked', 'aria-hidden'],
                ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml);base64,|\/|#)/i,
            });
        } catch (pErr) {
            console.warn('[DOMPurify Warning]:', pErr);
        }
    }

    return rendered;
}

function renderAvatarContent(profile, fallbackChar) {
    if (profile && profile.image) {
        return `<img src="data:${profile.image_mime};base64,${profile.image}" alt="${profile.name || fallbackChar}">`;
    }
    if (fallbackChar === 'S') {
        const isLight = window.ShiroTheme && typeof window.ShiroTheme.isLightActive === 'function' && window.ShiroTheme.isLightActive();
        const iconUrl = isLight ? '/static/icons/shiroharu-light.svg' : '/static/icons/shiroharu-dark.svg';
        return `<img src="${iconUrl}" alt="ShiroHaru" class="shiro-theme-icon">`;
    }
    return profile?.name?.[0]?.toUpperCase() || fallbackChar;
}

const CODE_LANG_EXT_MAP = {
    'html': 'html',
    'htm': 'html',
    'xhtml': 'html',
    'css': 'css',
    'scss': 'scss',
    'sass': 'sass',
    'less': 'less',
    'js': 'js',
    'javascript': 'js',
    'jsx': 'jsx',
    'ts': 'ts',
    'typescript': 'ts',
    'tsx': 'tsx',
    'vue': 'vue',
    'svelte': 'svelte',
    'astro': 'astro',
    'py': 'py',
    'python': 'py',
    'pyw': 'py',
    'ipynb': 'ipynb',
    'json': 'json',
    'jsonl': 'jsonl',
    'json5': 'json5',
    'xml': 'xml',
    'yaml': 'yaml',
    'yml': 'yaml',
    'toml': 'toml',
    'sql': 'sql',
    'prisma': 'prisma',
    'graphql': 'graphql',
    'gql': 'graphql',
    'c': 'c',
    'cpp': 'cpp',
    'c++': 'cpp',
    'cc': 'cpp',
    'cxx': 'cpp',
    'h': 'h',
    'hpp': 'hpp',
    'hh': 'hpp',
    'cs': 'cs',
    'csharp': 'cs',
    'java': 'java',
    'kt': 'kt',
    'kotlin': 'kt',
    'kts': 'kts',
    'rs': 'rs',
    'rust': 'rs',
    'go': 'go',
    'golang': 'go',
    'php': 'php',
    'rb': 'rb',
    'ruby': 'rb',
    'sh': 'sh',
    'bash': 'sh',
    'zsh': 'sh',
    'ps1': 'ps1',
    'powershell': 'ps1',
    'bat': 'bat',
    'cmd': 'cmd',
    'r': 'r',
    'dart': 'dart',
    'swift': 'swift',
    'lua': 'lua',
    'pl': 'pl',
    'pm': 'pm',
    'dockerfile': 'dockerfile',
    'docker': 'dockerfile',
    'makefile': 'mk',
    'make': 'mk',
    'cmake': 'cmake',
    'proto': 'proto',
    'ini': 'ini',
    'cfg': 'cfg',
    'conf': 'conf',
    'properties': 'properties',
    'env': 'env',
    'markdown': 'md',
    'md': 'md',
    'txt': 'txt',
    'text': 'txt'
};

function resolveCodeBlockMeta(wrapper) {
    if (!wrapper) return null;
    const codeEl = wrapper.querySelector('code');
    if (!codeEl) return null;
    const text = codeEl.innerText || codeEl.textContent;
    if (!text) return null;

    const rawLang = (wrapper.dataset.lang || '').trim().toLowerCase();
    const ext = CODE_LANG_EXT_MAP[rawLang] || (rawLang && /^[a-z0-9]+$/.test(rawLang) ? rawLang : 'txt');

    let filename = sanitizeDownloadFilename(wrapper.dataset.filename || '');
    if (!filename) {
        const firstLines = text.split('\n').slice(0, 5).join('\n');
        const fnMatch = firstLines.match(/(?:SHIRO_FILE|filename|file|nama\s+berkas|name)\s*[:=]\s*([a-zA-Z0-9_\-\.\/\\]+\.[a-zA-Z0-9]+)/i)
                     || firstLines.match(/^(?:(?:\/\/|#|<!--|\/\*|--)\s*)([a-zA-Z0-9_\-]+\.[a-zA-Z0-9]+)/m);
        if (fnMatch && fnMatch[1]) {
            filename = sanitizeDownloadFilename(fnMatch[1]);
        }
    }
    if (!filename && looksLikeCodeFilename(rawLang)) {
        filename = sanitizeDownloadFilename(rawLang);
    }

    if (!filename) {
        if (ext === 'html') filename = 'index.html';
        else if (ext === 'css') filename = 'style.css';
        else if (ext === 'js') filename = 'script.js';
        else if (ext === 'ts') filename = 'main.ts';
        else if (ext === 'jsx') filename = 'App.jsx';
        else if (ext === 'tsx') filename = 'App.tsx';
        else if (ext === 'vue') filename = 'App.vue';
        else if (ext === 'py') filename = 'main.py';
        else if (ext === 'json') filename = 'data.json';
        else if (ext === 'sql') filename = 'query.sql';
        else if (ext === 'sh') filename = 'script.sh';
        else if (ext === 'ps1') filename = 'script.ps1';
        else if (ext === 'cpp' || ext === 'c' || ext === 'cs' || ext === 'java' || ext === 'go' || ext === 'rs') filename = `main.${ext}`;
        else if (ext === 'dockerfile') filename = 'Dockerfile';
        else filename = `shiro_${rawLang || 'code'}.${ext}`;
    }

    const mimeTypes = {
        'html': 'text/html;charset=utf-8',
        'css': 'text/css;charset=utf-8',
        'js': 'text/javascript;charset=utf-8',
        'ts': 'text/typescript;charset=utf-8',
        'py': 'text/x-python;charset=utf-8',
        'json': 'application/json;charset=utf-8',
        'xml': 'application/xml;charset=utf-8',
        'md': 'text/markdown;charset=utf-8',
        'sql': 'text/plain;charset=utf-8',
        'sh': 'application/x-sh;charset=utf-8',
        'ps1': 'text/plain;charset=utf-8',
        'txt': 'text/plain;charset=utf-8'
    };
    const mimeType = mimeTypes[ext] || 'text/plain;charset=utf-8';
    return { text, filename, mimeType, ext, lang: rawLang };
}

function downloadCodeFromWrapper(wrapper, feedbackBtn = null, silent = false) {
    const meta = resolveCodeBlockMeta(wrapper);
    if (!meta) return null;
    try {
        const blob = new Blob([meta.text], { type: meta.mimeType });
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = meta.filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);

        if (feedbackBtn) {
            const span = feedbackBtn.querySelector('span');
            const icon = feedbackBtn.querySelector('i');
            const oldText = span ? span.textContent : '';
            const origIconCls = icon ? icon.className : 'ph ph-download-simple';
            if (span && feedbackBtn.classList.contains('btn-download-code')) {
                span.textContent = t('downloaded_code') || 'Tersimpan';
            }
            if (icon) icon.className = 'ph ph-check';
            feedbackBtn.classList.add('download-success');
            setTimeout(() => {
                if (span && feedbackBtn.classList.contains('btn-download-code')) {
                    span.textContent = oldText || t('download_code') || 'Unduh';
                }
                if (icon) icon.className = origIconCls;
                feedbackBtn.classList.remove('download-success');
            }, 2000);
        }

        if (!silent && typeof showToast === 'function') {
            const toastMsg = currentLang === 'en'
                ? `File "${meta.filename}" downloaded`
                : `Berkas "${meta.filename}" berhasil diunduh`;
            showToast(toastMsg);
        }
        return meta.filename;
    } catch (err) {
        console.error('Error downloading code snippet:', err);
        if (!silent && typeof showToast === 'function') {
            showToast(currentLang === 'en' ? 'Download failed' : 'Gagal mengunduh berkas');
        }
        return null;
    }
}

function downloadCodeSnippet(btn) {
    const wrapper = btn ? btn.closest('.code-block-wrapper') : null;
    if (!wrapper) return;
    downloadCodeFromWrapper(wrapper, btn, false);
}

function syncQuickCodeDownloadsInMsg(msgEl) {
    if (!msgEl || !msgEl.classList.contains('assistant')) return;
    const container = msgEl.querySelector('.bubble-container');
    if (!container) return;
    const wrappers = Array.from(container.querySelectorAll('.code-block-wrapper')).filter(
        wr => wr.dataset.downloadable !== 'false'
    );
    const existingBar = container.querySelector('.msg-quick-downloads');
    if (!wrappers.length) {
        if (existingBar) existingBar.remove();
        return;
    }

    const bar = existingBar || document.createElement('div');
    bar.className = 'msg-quick-downloads';
    bar.innerHTML = '';

    wrappers.forEach((wr) => {
        const meta = resolveCodeBlockMeta(wr);
        if (!meta) return;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'msg-quick-dl-chip';
        chip.title = `${t('download_code')}: ${meta.filename}`;
        chip.innerHTML = `<i class="ph ph-download-simple"></i> <span>${escapeHtml(meta.filename)}</span>`;
        chip.addEventListener('click', () => downloadCodeFromWrapper(wr, chip, false));
        bar.appendChild(chip);
    });

    if (wrappers.length > 1) {
        const allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = 'msg-quick-dl-all';
        allBtn.title = t('download_all_files');
        allBtn.innerHTML = `<i class="ph ph-download-simple"></i> <span>${escapeHtml(t('download_all_files'))} (${wrappers.length})</span>`;
        allBtn.addEventListener('click', () => {
            const downloaded = [];
            wrappers.forEach((wr, idx) => {
                setTimeout(() => {
                    const nm = downloadCodeFromWrapper(wr, idx === 0 ? allBtn : null, true);
                    if (nm) downloaded.push(nm);
                    if (idx === wrappers.length - 1 && downloaded.length && typeof showToast === 'function') {
                        showToast(
                            currentLang === 'en'
                                ? `Downloaded ${downloaded.length} files`
                                : `${downloaded.length} berkas berhasil diunduh`
                        );
                    }
                }, idx * 180);
            });
        });
        bar.appendChild(allBtn);
    }

    if (!existingBar) {
        const anchor = container.querySelector('.ag-artifacts-wrap') || container.querySelector('.msg-actions-bar');
        if (anchor) container.insertBefore(bar, anchor);
        else container.appendChild(bar);
    }
    updateQuickFilesBadge();
}

function copyCodeSnippet(btn) {
    const wrapper = btn.closest('.code-block-wrapper');
    if (!wrapper) return;
    const codeEl = wrapper.querySelector('code');
    if (!codeEl) return;
    const text = codeEl.innerText || codeEl.textContent;
    navigator.clipboard.writeText(text).then(() => {
        const span = btn.querySelector('span');
        const icon = btn.querySelector('i');
        const oldText = span ? span.textContent : '';
        if (span) span.textContent = t('copied_code') || 'Tersalin';
        if (icon) icon.className = 'ph ph-check';
        btn.classList.add('copy-success');
        setTimeout(() => {
            if (span) span.textContent = oldText || t('copy_code') || 'Salin';
            if (icon) icon.className = 'ph ph-copy';
            btn.classList.remove('copy-success');
        }, 2000);
    });
}

function copyMessageText(btn) {
    const bubble = btn.closest('.message').querySelector('.bubble');
    if (!bubble) return;
    const orig = bubble.getAttribute('data-original-text') || bubble.innerText;
    navigator.clipboard.writeText(orig).then(() => {
        const oldHTML = btn.innerHTML;
        btn.innerHTML = '<i class="ph ph-check"></i>';
        setTimeout(() => { btn.innerHTML = oldHTML; }, 1500);
    });
}

function toggleMermaidCode(btn) {
    const container = btn.closest('.mermaid-container');
    if (!container) return;
    const rawCode = container.querySelector('.mermaid-raw-code');
    if (!rawCode) return;
    rawCode.classList.toggle('hidden');
    const isHidden = rawCode.classList.contains('hidden');
    btn.innerHTML = isHidden ? '<i class="ph ph-code"></i> Lihat kode' : '<i class="ph ph-eye-slash"></i> Sembunyikan kode';
}

function toggleStatusCard(header) {
    const card = header.closest('.agent-status-card');
    if (!card) return;
    const body = card.querySelector('.status-card-body');
    const caret = card.querySelector('.status-card-caret');
    if (body) {
        body.classList.toggle('hidden');
        if (caret) {
            caret.className = body.classList.contains('hidden') ? 'ph ph-caret-down status-card-caret' : 'ph ph-caret-up status-card-caret';
        }
    }
}

function editUserPrompt(btn) {
    const bubble = btn.closest('.message').querySelector('.bubble');
    if (!bubble) return;
    const orig = bubble.getAttribute('data-original-text') || bubble.innerText;
    userInput.value = orig;
    adjustInputHeight();
    userInput.focus();
    const inputCard = document.querySelector('.input-card');
    if (inputCard) {
        inputCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
}

function regenerateLastResponse() {
    if (isActiveSessionGenerating()) return;
    const userMessages = document.querySelectorAll('.message.user .bubble');
    if (userMessages.length === 0) return;
    const lastUserBubble = userMessages[userMessages.length - 1];
    const lastPrompt = lastUserBubble.getAttribute('data-original-text') || lastUserBubble.innerText;
    if (lastPrompt) {
        userInput.value = lastPrompt;
        sendMessage();
    }
}

let lastFailedPayload = null;
function retryLastFailedMessage() {
    if (lastFailedPayload && (lastFailedPayload.message || lastFailedPayload.images?.length || lastFailedPayload.documents?.length || lastFailedPayload.videos?.length)) {
        const retryPayload = { ...lastFailedPayload };
        if (userInput && retryPayload.message) userInput.value = '';
        sendMessage(retryPayload);
    }
}

function addErrorMessage(errorMsg, failedPayload = null) {
    lastFailedPayload = failedPayload;
    const messageDiv = document.createElement('div');
    messageDiv.className = 'message system';
    messageDiv.innerHTML = `
        <div class="error-retry-card">
            <div class="error-retry-card-msg">
                <i class="ph ph-warning-circle"></i>
                <span>${escapeHtml(String(errorMsg || 'Terjadi kesalahan.'))}</span>
            </div>
            <button type="button" class="btn-retry-action" onclick="retryLastFailedMessage()">
                <i class="ph ph-arrows-clockwise"></i> Coba lagi
            </button>
        </div>
    `;
    if (chatMessages) {
        chatMessages.appendChild(messageDiv);
        scrollToBottom();
    }
}

const CODE_EXTENSIONS_SET = new Set([
    'py', 'pyw', 'pyi', 'ipynb', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'vue', 'svelte', 'astro',
    'html', 'htm', 'css', 'scss', 'sass', 'less', 'java', 'c', 'cpp', 'cc', 'cxx', 'h', 'hpp', 'hh',
    'cs', 'go', 'rs', 'php', 'rb', 'swift', 'kt', 'kts', 'scala', 'dart', 'lua', 'pl', 'pm', 'r', 'jl',
    'zig', 'nim', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'bat', 'cmd', 'awk', 'sed', 'dockerfile',
    'sql', 'prisma', 'graphql', 'gql', 'json', 'jsonl', 'json5', 'yaml', 'yml', 'toml', 'xml',
    'ini', 'cfg', 'conf', 'config', 'properties', 'env', 'proto', 'makefile', 'cmake'
]);

function toggleAgThought(btn) {
    const block = btn ? btn.closest('.ag-thought-block') : null;
    if (!block) return;
    block.dataset.userToggled = 'true';
    block.classList.toggle('is-open');
}

function buildAgentStepsHTML(steps) {
    if (!Array.isArray(steps) || !steps.length) return '';
    return steps.map((st, idx) => {
        const statusVal = st.status || 'done';
        const stepId = st.id || `step_${idx}`;
        let iconHTML = '<i class="ph ph-check-circle"></i>';
        if (statusVal === 'running') iconHTML = '<span class="ag-spinner-ring" aria-hidden="true"></span>';
        else if (statusVal === 'failed') iconHTML = '<i class="ph ph-x-circle"></i>';
        const titleStr = escapeHtml(st.title || '');
        const fbStr = st.feedback ? `<div class="ag-trace-step-feedback">${escapeHtml(st.feedback)}</div>` : '';
        return `
            <div class="ag-trace-step status-${escapeHtml(statusVal)}" data-step-id="${escapeHtml(stepId)}">
                <span class="ag-trace-step-icon">${iconHTML}</span>
                <div class="ag-trace-step-content">
                    <div class="ag-trace-step-title">${titleStr}</div>
                    ${fbStr}
                </div>
            </div>
        `;
    }).join('');
}

function _computeThoughtMetaLabels(meta) {
    const steps = Array.isArray(meta.agent_steps) ? meta.agent_steps : [];
    const thoughtText = (meta.thought_content || '').trim();
    const isRunning = Boolean(meta.is_running);
    const isOpen = isRunning || Boolean(meta.force_open);
    const dur = meta.thought_duration_sec;
    const isEn = currentLang === 'en';
    let titleLabel = isEn ? 'Working...' : 'Bekerja...';
    if (!isRunning) {
        if (dur !== null && dur !== undefined) {
            const unit = isEn ? `${dur}s` : `${dur}d`;
            const verb = isEn ? `Worked for ${unit}` : `Bekerja selama ${unit}`;
            titleLabel = `${verb}${steps.length ? ` · ${steps.length} ${isEn ? (steps.length > 1 ? 'steps' : 'step') : 'langkah'}` : ''}`;
        } else if (steps.length) {
            titleLabel = isEn
                ? `Worked · ${steps.length} step${steps.length > 1 ? 's' : ''}`
                : `Selesai · ${steps.length} langkah`;
        } else {
            titleLabel = isEn ? 'Completed' : 'Selesai';
        }
    } else {
        const liveSec = meta.live_elapsed_sec !== undefined ? ` ${meta.live_elapsed_sec}${isEn ? 's' : 'd'}` : '';
        if (steps.length) {
            const runningStep = steps.find(s => s.status === 'running') || steps[steps.length - 1];
            const baseTitle = runningStep && runningStep.title ? runningStep.title : (isEn ? 'Working' : 'Memproses');
            titleLabel = `${baseTitle}...${liveSec}`;
        } else {
            titleLabel = `${isEn ? 'Working...' : 'Bekerja...'}${liveSec}`;
        }
    }
    return { steps, thoughtText, isRunning, isOpen, titleLabel };
}

function renderAgentThoughtHTML(meta) {
    if (!meta) return '';
    const { steps, thoughtText, isRunning, isOpen, titleLabel } = _computeThoughtMetaLabels(meta);
    if (!steps.length && !thoughtText) return '';

    const iconHtml = isRunning
        ? '<span class="ag-spinner-ring" aria-hidden="true"></span>'
        : '<i class="ph ph-sparkle"></i>';

    const reasoningHTML = thoughtText ? `
        <div class="ag-thought-reasoning">
            <div class="ag-thought-reasoning-label">AGENT ANALYSIS · EN</div>
            <div class="ag-thought-reasoning-text">${escapeHtml(thoughtText)}</div>
        </div>
    ` : '';

    return `
        <div class="ag-thought-block ${isOpen ? 'is-open' : ''} ${isRunning ? 'is-running' : 'is-done'}">
            <button type="button" class="ag-thought-toggle" onclick="toggleAgThought(this)">
                <span class="ag-thought-rule"></span>
                <span class="ag-thought-pill">
                    ${iconHtml}
                    <span class="ag-thought-title">${escapeHtml(titleLabel)}</span>
                    <i class="ph ph-caret-down ag-thought-caret"></i>
                </span>
                <span class="ag-thought-rule"></span>
            </button>
            <div class="ag-thought-body">
                <div class="ag-trace-steps">${buildAgentStepsHTML(steps)}</div>
                ${reasoningHTML}
            </div>
        </div>
    `;
}

function _patchTraceStepsInPlace(stepsContainer, steps) {
    if (!stepsContainer) return;
    const desiredIds = new Set();
    steps.forEach((st, idx) => {
        const sid = String(st.id || `step_${idx}`);
        desiredIds.add(sid);
        const statusVal = st.status || 'done';
        let row = Array.from(stepsContainer.children).find(el => el.dataset.stepId === sid);
        if (!row) {
            const holder = document.createElement('div');
            holder.innerHTML = buildAgentStepsHTML([{ ...st, id: sid }]);
            row = holder.firstElementChild;
            if (row) stepsContainer.appendChild(row);
            return;
        }
        const prevStatus = row.classList.contains('status-running')
            ? 'running'
            : (row.classList.contains('status-failed') ? 'failed' : 'done');
        if (prevStatus !== statusVal) {
            row.classList.remove('status-running', 'status-done', 'status-failed');
            row.classList.add(`status-${statusVal}`);
            const iconBox = row.querySelector('.ag-trace-step-icon');
            if (iconBox) {
                if (statusVal === 'running') {
                    if (!iconBox.querySelector('.ag-spinner-ring')) {
                        iconBox.innerHTML = '<span class="ag-spinner-ring" aria-hidden="true"></span>';
                    }
                } else if (statusVal === 'failed') {
                    iconBox.innerHTML = '<i class="ph ph-x-circle"></i>';
                } else {
                    iconBox.innerHTML = '<i class="ph ph-check-circle"></i>';
                }
            }
        }
        const titleEl = row.querySelector('.ag-trace-step-title');
        if (titleEl && titleEl.textContent !== (st.title || '')) {
            titleEl.textContent = st.title || '';
        }
        const contentEl = row.querySelector('.ag-trace-step-content');
        let fbEl = row.querySelector('.ag-trace-step-feedback');
        if (st.feedback) {
            if (!fbEl && contentEl) {
                fbEl = document.createElement('div');
                fbEl.className = 'ag-trace-step-feedback';
                contentEl.appendChild(fbEl);
            }
            if (fbEl && fbEl.textContent !== st.feedback) {
                fbEl.textContent = st.feedback;
            }
        } else if (fbEl) {
            fbEl.remove();
        }
    });
    Array.from(stepsContainer.children).forEach(child => {
        if (!desiredIds.has(child.dataset.stepId)) {
            child.remove();
        }
    });
}

function syncAgThoughtInMsg(msgEl, meta) {
    if (!msgEl || !meta) return;
    const container = msgEl.querySelector('.bubble-container');
    if (!container) return;
    const existing = container.querySelector('.ag-thought-block');
    const { steps, thoughtText, isRunning, isOpen, titleLabel } = _computeThoughtMetaLabels(meta);

    if (!steps.length && !thoughtText) {
        if (existing) existing.remove();
        return;
    }

    // Mount awal jika belum ada di DOM
    if (!existing) {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = renderAgentThoughtHTML(meta);
        const nextBlock = wrapper.firstElementChild;
        if (!nextBlock) return;
        const bubble = container.querySelector('.bubble');
        if (bubble) container.insertBefore(nextBlock, bubble);
        else container.prepend(nextBlock);
        const rBoxNew = nextBlock.querySelector('.ag-thought-reasoning-text');
        if (rBoxNew) rBoxNew.scrollTop = rBoxNew.scrollHeight;
        return;
    }

    // In-place DOM patching agar animasi .ag-spinner-ring berjalan mulus 60fps tanpa reset
    const prevUserToggled = existing.dataset.userToggled === 'true';
    if (!prevUserToggled) {
        existing.classList.toggle('is-open', isOpen);
    }
    existing.classList.toggle('is-running', isRunning);
    existing.classList.toggle('is-done', !isRunning);

    const pill = existing.querySelector('.ag-thought-pill');
    if (pill) {
        const hasSpinner = Boolean(pill.querySelector('.ag-spinner-ring'));
        const curIcon = pill.querySelector('.ag-spinner-ring, i:not(.ag-thought-caret)');
        if (isRunning && !hasSpinner) {
            const sp = document.createElement('span');
            sp.className = 'ag-spinner-ring';
            sp.setAttribute('aria-hidden', 'true');
            if (curIcon) curIcon.replaceWith(sp);
            else pill.prepend(sp);
        } else if (!isRunning && hasSpinner) {
            const ic = document.createElement('i');
            ic.className = 'ph ph-sparkle';
            if (curIcon) curIcon.replaceWith(ic);
        }
        const titleEl = pill.querySelector('.ag-thought-title');
        if (titleEl && titleEl.textContent !== titleLabel) {
            titleEl.textContent = titleLabel;
        }
    }

    const bodyEl = existing.querySelector('.ag-thought-body');
    if (bodyEl) {
        let stepsBox = bodyEl.querySelector('.ag-trace-steps');
        if (!stepsBox) {
            stepsBox = document.createElement('div');
            stepsBox.className = 'ag-trace-steps';
            bodyEl.prepend(stepsBox);
        }
        _patchTraceStepsInPlace(stepsBox, steps);

        let rWrap = bodyEl.querySelector('.ag-thought-reasoning');
        if (thoughtText) {
            if (!rWrap) {
                rWrap = document.createElement('div');
                rWrap.className = 'ag-thought-reasoning';
                rWrap.innerHTML = `<div class="ag-thought-reasoning-label">AGENT ANALYSIS · EN</div><div class="ag-thought-reasoning-text"></div>`;
                bodyEl.appendChild(rWrap);
            }
            const rBox = rWrap.querySelector('.ag-thought-reasoning-text');
            if (rBox) {
                if (rBox.textContent !== thoughtText) rBox.textContent = thoughtText;
                rBox.scrollTop = rBox.scrollHeight;
            }
        } else if (rWrap) {
            rWrap.remove();
        }
    }
}

function renderArtifactsHTML(artifacts) {
    if (!Array.isArray(artifacts) || !artifacts.length) return '';
    const cards = artifacts.map(art => {
        if (!art || !art.filename || !art.download_url) return '';
        const isArch = art.kind === 'archive';
        const isVideo = art.kind === 'video';
        const iconCls = isArch ? 'ph-file-zip' : (isVideo ? 'ph-film-strip' : 'ph-file-code');
        const fmtBadge = (art.format || 'file').toUpperCase();
        const countStr = isArch && art.file_count ? ` · ${art.file_count} berkas` : (isVideo && art.duration_sec ? ` · ${art.duration_sec}s · ${art.resolution || ''}` : '');
        const metaLine = `${fmtBadge} · ${art.size_label || ''}${countStr}`;
        const safeName = escapeHtml(art.filename);
        const safeUrl = escapeHtml(art.download_url);
        const videoPlayerHTML = isVideo ? `
            <video class="ag-artifact-video-player" controls playsinline preload="metadata" src="${escapeHtml(art.video_url || (art.download_url + '?inline=1'))}"></video>
        ` : '';

        let subFilesHTML = '';
        if (isArch && Array.isArray(art.individual_files) && art.individual_files.length) {
            const links = art.individual_files.map(sf => `
                <a class="ag-artifact-subfile-link" href="${escapeHtml(sf.download_url)}" download="${escapeHtml(sf.filename)}" title="Unduh ${escapeHtml(sf.rel_path || sf.filename)}">
                    <i class="ph ph-download-simple"></i>
                    <span>${escapeHtml(sf.rel_path || sf.filename)}</span>
                </a>
            `).join('');
            subFilesHTML = `
                <details class="ag-artifact-files-details">
                    <summary>Lihat &amp; unduh berkas di dalam (${art.individual_files.length})</summary>
                    <div class="ag-artifact-files-list">${links}</div>
                </details>
            `;
        }
        const noteHTML = art.note ? `<div class="ag-artifact-note"><i class="ph ph-info"></i> ${escapeHtml(art.note)}</div>` : '';

        return `
            <div class="ag-artifact-card">
                ${videoPlayerHTML}
                <div class="ag-artifact-main">
                    <div class="ag-artifact-info">
                        <span class="ag-artifact-icon"><i class="ph ${iconCls}"></i></span>
                        <div class="ag-artifact-meta">
                            <div class="ag-artifact-name">${safeName}</div>
                            <div class="ag-artifact-sub">${escapeHtml(metaLine)}</div>
                        </div>
                    </div>
                    <a class="ag-artifact-dl-btn" href="${safeUrl}" download="${safeName}">
                        <i class="ph ph-download-simple"></i>
                        <span>Unduh ${safeName}</span>
                    </a>
                </div>
                ${subFilesHTML}
                ${noteHTML}
            </div>
        `;
    }).filter(Boolean).join('');

    return cards ? `<div class="ag-artifacts-wrap">${cards}</div>` : '';
}

function syncArtifactsInMsg(msgEl, artifacts) {
    if (!msgEl || !Array.isArray(artifacts) || !artifacts.length) return;
    const container = msgEl.querySelector('.bubble-container');
    if (!container) return;
    const oldWrap = container.querySelector('.ag-artifacts-wrap');
    const holder = document.createElement('div');
    holder.innerHTML = renderArtifactsHTML(artifacts);
    const nextWrap = holder.firstElementChild;
    if (!nextWrap) return;
    if (oldWrap) {
        oldWrap.replaceWith(nextWrap);
    } else {
        const actionsBar = container.querySelector('.msg-actions-bar');
        if (actionsBar) container.insertBefore(nextWrap, actionsBar);
        else container.appendChild(nextWrap);
    }
}

function renderWebSourcesHTML(agentActionData) {
    if (!agentActionData || typeof agentActionData !== 'object') return '';
    const details = (agentActionData.details && typeof agentActionData.details === 'object') ? agentActionData.details : {};
    const rawSources = Array.isArray(agentActionData.sources) && agentActionData.sources.length
        ? agentActionData.sources
        : (Array.isArray(details.sources) ? details.sources : []);
    const rawImages = Array.isArray(agentActionData.web_images) && agentActionData.web_images.length
        ? agentActionData.web_images
        : (Array.isArray(details.images) ? details.images : []);

    const sources = rawSources.filter(s => s && s.url && /^https?:\/\//i.test(s.url));
    const webImages = rawImages.filter(im => im && im.url && /^(?:https?:\/\/|\/api\/|\/uploads\/|\/images\/)/i.test(im.url));
    if (!sources.length && !webImages.length) return '';

    const chipsHTML = sources.slice(0, 6).map(s => {
        const label = escapeHtml(s.title || s.domain || s.url);
        const safeUrl = escapeHtml(s.url);
        return `
            <a class="ag-source-chip" href="${safeUrl}" target="_blank" rel="noopener noreferrer" title="${safeUrl}">
                <i class="ph ph-link"></i>
                <span>${label}</span>
            </a>
        `;
    }).join('');

    const imgsHTML = webImages.slice(0, 6).map((im, idx) => {
        const rawUrl = String(im.url || '');
        const displayUrl = resolveDisplayImageUrl(rawUrl);
        const safeDisplayUrl = escapeHtml(displayUrl);
        const safeRawUrl = escapeHtml(rawUrl);
        const safeTitle = escapeHtml(im.title || `Gambar Web #${idx + 1}`);
        const jsUrl = displayUrl.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const jsTitle = String(im.title || `Gambar Web #${idx + 1}`).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        return `
            <div class="ag-web-img-card" onclick="openImageLightbox('${jsUrl}', '${jsTitle}')" title="${safeTitle}">
                <img src="${safeDisplayUrl}" data-raw-src="${safeRawUrl}" alt="${safeTitle}" loading="lazy" onerror="if(this.dataset.rawSrc && this.src !== this.dataset.rawSrc){this.src=this.dataset.rawSrc;}">
            </div>
        `;
    }).join('');

    return `
        <div class="ag-sources-wrap">
            ${sources.length ? `<div class="ag-sources-title"><i class="ph ph-globe"></i> <span>${escapeHtml(t('sources_browser'))} (${sources.length})</span></div><div class="ag-sources-chips">${chipsHTML}</div>` : ''}
            ${webImages.length ? `<div class="ag-web-images-row">${imgsHTML}</div>` : ''}
        </div>
    `;
}

function syncWebSourcesInMsg(msgEl, agentActionData) {
    if (!msgEl || !agentActionData) return;
    const container = msgEl.querySelector('.bubble-container');
    if (!container) return;
    const oldWrap = container.querySelector('.ag-sources-wrap');
    const holder = document.createElement('div');
    holder.innerHTML = renderWebSourcesHTML(agentActionData);
    const nextWrap = holder.firstElementChild;
    if (!nextWrap) return;
    if (oldWrap) {
        oldWrap.replaceWith(nextWrap);
    } else {
        const anchor = container.querySelector('.ag-artifacts-wrap') || container.querySelector('.msg-actions-bar');
        if (anchor) container.insertBefore(nextWrap, anchor);
        else container.appendChild(nextWrap);
    }
}

// Add message ke chat
function addMessage(role, content, imageUrl = null, docName = null, docUrl = null, docType = null, docText = null, agentActionData = null, msgId = null, isPinned = false, meta = null) {
    const hasText = content !== null && content !== undefined && String(content).trim().length > 0;
    const hasMultiAttach = Boolean(meta && ((meta.documents && meta.documents.length) || (meta.images && meta.images.length) || (meta.videos && meta.videos.length)));
    const hasMeta = Boolean(hasMultiAttach || (meta && ((meta.agent_steps && meta.agent_steps.length) || meta.thought_content || (meta.artifacts && meta.artifacts.length) || (meta.attachments && meta.attachments.length) || meta.is_running || meta.is_streaming_mount)));
    if (!hasText && !imageUrl && !docName && !docText && !agentActionData && !hasMeta) {
        // Jangan pernah merender pesan hantu atau bubble kosong tanpa konten
        return null;
    }

    const resolvedId = msgId || `msg-local-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    if (typeof syncChatHeroVisibility === 'function') syncChatHeroVisibility(true);
    const pinnedState = Boolean(isPinned);

    const messageDiv = document.createElement('div');
    messageDiv.className = `message ${role}${pinnedState ? ' is-pinned' : ''}`;
    messageDiv.dataset.msgId = resolvedId;
    messageDiv.dataset.role = role;
    messageDiv.dataset.pinned = pinnedState ? 'true' : 'false';
    
    let avatarHTML = '';
    if (role === 'assistant') {
        avatarHTML = `<div class="avatar shiro-avatar">${renderAvatarContent(aiProfile, 'S')}</div>`;
    } else if (role === 'user') {
        avatarHTML = `<div class="avatar user-avatar">${renderAvatarContent(userProfile, 'U')}</div>`;
    }

    const formattedContent = parseMessageContent(content);

    const escapedContent = (content || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    
    let attachmentHTML = '';
    const renderDocCardItem = (dName, dUrl, dType) => {
        const ext = (dName.split('.').pop() || '').toLowerCase();
        let iconClass = 'ph-file-text';
        let badgeColor = 'badge-txt';
        let typeLabel = (dType || ext).toUpperCase() || 'DOC';
        if (ext === 'pdf') { iconClass = 'ph-file-pdf'; badgeColor = 'badge-pdf'; typeLabel = 'PDF'; }
        else if (['doc', 'docx'].includes(ext)) { iconClass = 'ph-file-doc'; badgeColor = 'badge-doc'; typeLabel = 'WORD'; }
        else if (['csv', 'tsv'].includes(ext)) { iconClass = 'ph-file-csv'; badgeColor = 'badge-csv'; typeLabel = 'CSV'; }
        else if (CODE_EXTENSIONS_SET.has(ext) || CODE_EXTENSIONS_SET.has((dType || '').toLowerCase())) {
            iconClass = 'ph-file-code'; badgeColor = 'badge-code'; typeLabel = (ext || dType || 'CODE').toUpperCase();
        }
        const safeFilename = (dName || 'document').replace(/"/g, '&quot;');
        const safeDocUrl = dUrl || `/api/files/${encodeURIComponent(dName)}`;
        const jsFilename = (dName || 'document').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const jsUrl = safeDocUrl.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const jsType = ext.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        return `
            <div class="chat-doc-card ${badgeColor}" onclick="openDocModal('${jsFilename}', '${jsUrl}', '${jsType}')" title="Klik untuk membuka ${safeFilename}">
                <div class="chat-doc-icon">
                    <i class="ph ${iconClass}"></i>
                    <span class="chat-doc-type">${typeLabel}</span>
                </div>
                <div class="chat-doc-info">
                    <div class="chat-doc-name" title="${safeFilename}">${safeFilename}</div>
                    <div class="chat-doc-meta">
                        <span class="chat-doc-action"><i class="ph ph-eye"></i> <span data-i18n="view_doc_action">${t('view_doc_action')}</span></span>
                    </div>
                </div>
                <button type="button" class="chat-doc-open-btn" onclick="event.stopPropagation(); window.open('${jsUrl}', '_blank')" title="Buka di Tab Baru">
                    <i class="ph ph-arrow-square-out"></i>
                </button>
            </div>
        `;
    };

    const metaDocs = (meta && Array.isArray(meta.documents) && meta.documents.length) ? meta.documents : null;
    if (metaDocs) {
        metaDocs.forEach(dItem => {
            if (dItem && dItem.filename) {
                attachmentHTML += renderDocCardItem(dItem.filename, dItem.url || `/api/files/${encodeURIComponent(dItem.filename)}`, dItem.file_type || '');
            }
        });
    } else if (docName) {
        attachmentHTML += renderDocCardItem(docName, docUrl, docType);
    }

    const metaVideos = (meta && Array.isArray(meta.videos) && meta.videos.length) ? meta.videos : null;
    if (metaVideos) {
        metaVideos.forEach(vItem => {
            if (!vItem || !vItem.filename) return;
            const vUrl = vItem.blobUrl || vItem.url || '';
            const metaTxt = `${vItem.filename}${vItem.duration_sec ? ` · ${Number(vItem.duration_sec).toFixed(1)}s` : ''}${vItem.resolution ? ` · ${vItem.resolution}` : ''}`;
            const jsVidUrl = String(vUrl).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            const jsVidName = String(vItem.filename).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            attachmentHTML += `
                <div class="chat-video-wrap">
                    ${vUrl ? `<video class="chat-video-player" controls playsinline preload="metadata" src="${escapeHtml(vUrl)}"></video>` : ''}
                    <div class="chat-video-caption ${vUrl ? 'is-clickable' : ''}" ${vUrl ? `onclick="openVideoLightbox('${jsVidUrl}', '${jsVidName}')" title="${escapeHtml(t('click_to_play_video'))}"` : ''}><i class="ph-fill ph-play-circle"></i> <span>${escapeHtml(metaTxt)}</span></div>
                </div>
            `;
        });
    }

    const metaImages = (meta && Array.isArray(meta.images) && meta.images.length) ? meta.images : null;
    if (metaImages && metaImages.length > 1) {
        attachmentHTML += `<div class="chat-multi-img-grid">${metaImages.map((u, idx) => {
            const jsImgUrl = String(u).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            return `<div class="chat-img-wrapper" onclick="openImageLightbox('${jsImgUrl}', 'Gambar #${idx + 1}')" title="Klik untuk membuka gambar"><img src="${escapeHtml(u)}" class="chat-img-attachment" alt="Foto #${idx + 1}" loading="lazy"></div>`;
        }).join('')}</div>`;
    } else if (imageUrl) {
        const jsImgUrl = imageUrl.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        attachmentHTML += `
            <div class="chat-img-wrapper" onclick="openImageLightbox('${jsImgUrl}', 'Foto Lampiran Chat')" title="Klik untuk membuka gambar">
                <img src="${imageUrl}" class="chat-img-attachment" alt="Foto Visual" loading="lazy">
            </div>
        `;
    }

    let statusCardHTML = '';
    if (role === 'assistant' && agentActionData && agentActionData.tool) {
        const tool = agentActionData.tool;
        const isSuccess = agentActionData.status === 'success';
        const dur = agentActionData.execution_time_sec ? `${agentActionData.execution_time_sec}s` : '';
        let toolIcon = 'ph-gear-six';
        let toolTitle = 'Eksekusi Tool';
        
        if (tool === 'weather_sat_check') {
            toolIcon = 'ph-cloud-sun';
            toolTitle = 'Satelit Cuaca';
        } else if (tool === 'google_web_search') {
            toolIcon = 'ph-magnifying-glass';
            toolTitle = 'Google Search';
        } else if (tool === 'web_browser_reader') {
            toolIcon = 'ph-globe';
            toolTitle = 'Web Browser Reader';
        } else if (tool === 'web_screenshot') {
            toolIcon = 'ph-camera';
            toolTitle = 'Tangkapan Layar Web';
        } else if (tool === 'powershell_terminal') {
            toolIcon = 'ph-terminal';
            toolTitle = 'PowerShell Terminal PC';
        } else if (tool === 'safe_calculator') {
            toolIcon = 'ph-calculator';
            toolTitle = 'Kalkulator Presisi';
        } else if (tool === 'realtime_clock') {
            toolIcon = 'ph-clock';
            toolTitle = 'Jam Dunia';
        } else if (tool === 'archive_packager') {
            toolIcon = 'ph-file-zip';
            toolTitle = 'Agent Archive Packager';
        } else if (tool === 'video_renderer') {
            toolIcon = 'ph-film-strip';
            toolTitle = 'Agent Video Renderer';
        } else if (tool === 'local_autonomous_agent') {
            toolIcon = 'ph-terminal-window';
            toolTitle = 'Antigravity Local Agent';
        }
        
        const obsText = agentActionData.observation || JSON.stringify(agentActionData.details || {}, null, 2);
        const escapedObs = (obsText || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const descText = (agentActionData.description || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        
        statusCardHTML = `
            <div class="agent-status-card ${isSuccess ? 'status-success' : 'status-error'}">
                <div class="status-card-header" onclick="toggleStatusCard(this)" title="Klik untuk melihat detail eksekusi">
                    <div class="status-card-title-group">
                        <span class="status-card-icon"><i class="ph ${toolIcon}"></i></span>
                        <span class="status-card-title">${toolTitle}: ${descText}</span>
                    </div>
                    <div class="status-card-end">
                        <span class="status-card-badge ${isSuccess ? 'status-badge-success' : 'status-badge-error'}">
                            <i class="ph ${isSuccess ? 'ph-check-circle' : 'ph-x-circle'}"></i> ${isSuccess ? 'Berhasil' : 'Gagal'}${dur ? ' · ' + dur : ''}
                        </span>
                        <i class="ph ph-caret-down status-card-caret"></i>
                    </div>
                </div>
                <div class="status-card-body hidden">
                    <pre class="status-code-pre"><code>${escapedObs}</code></pre>
                </div>
            </div>
        `;
    }

    const pinBtnHTML = `
        <button type="button" class="btn-msg-action pin-btn ${pinnedState ? 'pinned' : ''}" onclick="togglePinMessage(this)" title="${pinnedState ? t('unpin_msg') : t('pin_msg')}" aria-label="PIN">
            <i class="ph ${pinnedState ? 'ph-push-pin-slash' : 'ph-push-pin'}"></i>
        </button>
    `;

    let actionsBarHTML = '';
    if (role === 'user') {
        actionsBarHTML = `
            <div class="msg-actions-bar">
                ${pinBtnHTML}
                <button type="button" class="btn-msg-action" onclick="editUserPrompt(this)" title="${t('edit_msg')}" data-i18n-title="edit_msg" aria-label="Edit pesan">
                    <i class="ph ph-pencil-simple"></i>
                </button>
                <button type="button" class="btn-msg-action" onclick="copyMessageText(this)" title="${t('copy_msg')}" data-i18n-title="copy_msg" aria-label="Salin pesan">
                    <i class="ph ph-copy"></i>
                </button>
            </div>
        `;
    } else if (role === 'assistant') {
        actionsBarHTML = `
            <div class="msg-actions-bar">
                ${pinBtnHTML}
                <button type="button" class="btn-msg-action" onclick="copyMessageText(this)" title="${t('copy_reply')}" data-i18n-title="copy_reply" aria-label="Salin jawaban">
                    <i class="ph ph-copy"></i>
                </button>
                <button type="button" class="btn-msg-action" onclick="regenerateLastResponse()" title="${t('regen_reply')}" data-i18n-title="regen_reply" aria-label="Buat ulang jawaban">
                    <i class="ph ph-arrows-clockwise"></i>
                </button>
            </div>
        `;
    }

    let agThoughtHTML = '';
    let sourcesHTML = '';
    let artifactsHTML = '';
    if (role === 'assistant') {
        if (meta) {
            agThoughtHTML = renderAgentThoughtHTML(meta);
            artifactsHTML = renderArtifactsHTML(meta.artifacts) + (typeof renderAgentAttachmentsHTML === 'function' ? renderAgentAttachmentsHTML(meta.attachments) : '');
        }
        const actionObj = agentActionData || (meta && meta.agent_action) || null;
        if (actionObj) {
            sourcesHTML = renderWebSourcesHTML(actionObj);
        }
    }

    let innerBubbleHTML = '';
    innerBubbleHTML += `<div class="msg-pin-indicator ${pinnedState ? '' : 'hidden'}"><i class="ph-fill ph-push-pin"></i> <span data-i18n="pinned_badge">${t('pinned_badge')}</span></div>`;
    if (attachmentHTML) {
        innerBubbleHTML += `<div class="msg-attachment-wrap">${attachmentHTML}</div>`;
    }
    innerBubbleHTML += `<div class="msg-text">${formattedContent || ''}</div>`;

    messageDiv.innerHTML = `
        ${role === 'assistant' ? avatarHTML : ''}
        <div class="bubble-container">
            ${statusCardHTML}
            ${agThoughtHTML}
            <div class="bubble${!hasText && !attachmentHTML ? ' hidden' : ''}" data-original-text="${escapedContent}">${innerBubbleHTML}</div>
            ${sourcesHTML}
            ${artifactsHTML}
            ${actionsBarHTML}
        </div>
        ${role === 'user' ? avatarHTML : ''}
    `;
    
    chatMessages.appendChild(messageDiv);
    if (role === 'user') {
        scrollToBottom(true, true);
    } else {
        scrollToBottom(false, false);
    }

    if (typeof hljs !== 'undefined') {
        messageDiv.querySelectorAll('pre code[class*="language-"]').forEach(block => {
            try {
                hljs.highlightElement(block);
            } catch (e) {
                console.warn('[Highlight Warning]:', e);
            }
        });
    }

    if (typeof mermaid !== 'undefined') {
        messageDiv.querySelectorAll('.mermaid-container').forEach(async (container) => {
            const rawSource = container.querySelector('.mermaid-raw-source');
            const renderTarget = container.querySelector('.mermaid-diagram-render');
            if (rawSource && renderTarget) {
                const code = rawSource.textContent.trim();
                const renderId = `diag_${Date.now()}_${Math.floor(Math.random()*10000)}`;
                try {
                    const { svg } = await mermaid.render(renderId, code);
                    renderTarget.innerHTML = svg;
                } catch (mErr) {
                    console.warn('[Mermaid Render Error]:', mErr);
                    renderTarget.innerHTML = `<div class="mermaid-error"><i class="ph ph-warning"></i> Diagram tidak valid. Pilih "Lihat kode" untuk melihat sintaks aslinya.</div>`;
                }
            }
        });
    }

    if (role === 'assistant') {
        syncQuickCodeDownloadsInMsg(messageDiv);
    }
    updateQuickFilesBadge();

    return messageDiv;
}

// --- Sistem PIN Chat & Pinned Messages Drawer ---
async function togglePinMessage(btn) {
    const msgEl = btn.closest('.message');
    if (!msgEl) return;

    const msgId = msgEl.dataset.msgId || '';
    const bubble = msgEl.querySelector('.bubble');
    const rawContent = bubble ? decodeHtmlEntities(bubble.getAttribute('data-original-text') || '') : '';
    const currentlyPinned = msgEl.dataset.pinned === 'true';
    const nextPinned = !currentlyPinned;

    // Optimistic UI update
    applyPinStateToElement(msgEl, nextPinned);
    renderPinnedDrawer();

    try {
        const res = await fetch('/api/chat/pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message_id: msgId,
                pinned: nextPinned,
                content: rawContent
            })
        });
        const data = await res.json();
        if (res.ok && data.success) {
            if (data.message && data.message.id) {
                msgEl.dataset.msgId = data.message.id;
            }
            applyPinStateToElement(msgEl, data.pinned);
            renderPinnedDrawer();
            showToast(data.pinned ? t('msg_pinned_toast') : t('msg_unpinned_toast'));
        }
    } catch (e) {
        console.error('Error toggling pin:', e);
    }
}

function applyPinStateToElement(msgEl, isPinned) {
    if (!msgEl) return;
    const pinned = Boolean(isPinned);
    msgEl.dataset.pinned = pinned ? 'true' : 'false';
    msgEl.classList.toggle('is-pinned', pinned);

    const indicator = msgEl.querySelector('.msg-pin-indicator');
    if (indicator) {
        indicator.classList.toggle('hidden', !pinned);
    }

    const pinBtn = msgEl.querySelector('.pin-btn');
    if (pinBtn) {
        pinBtn.classList.toggle('pinned', pinned);
        pinBtn.title = pinned ? t('unpin_msg') : t('pin_msg');
        pinBtn.innerHTML = `<i class="ph ${pinned ? 'ph-push-pin-slash' : 'ph-push-pin'}"></i>`;
    }
}

function renderPinnedDrawer() {
    const badge = document.getElementById('pinned-count-badge');
    const navBtn = document.getElementById('pinned-messages-btn');
    const listEl = document.getElementById('pinned-drawer-list');
    if (!chatMessages) return;

    const pinnedEls = Array.from(chatMessages.querySelectorAll('.message.is-pinned'));
    const count = pinnedEls.length;

    if (badge) {
        badge.textContent = String(count);
        badge.classList.toggle('hidden', count === 0);
    }
    if (navBtn) {
        navBtn.classList.toggle('has-pins', count > 0);
    }

    if (!listEl) return;
    listEl.innerHTML = '';

    if (count === 0) {
        const emptyDiv = document.createElement('div');
        emptyDiv.className = 'session-empty';
        emptyDiv.style.padding = '8px 4px';
        emptyDiv.textContent = t('pinned_empty');
        listEl.appendChild(emptyDiv);
        return;
    }

    pinnedEls.forEach(msgEl => {
        const msgId = msgEl.dataset.msgId;
        const role = msgEl.dataset.role === 'user' ? t('tab_user') : 'Shiro';
        const bubble = msgEl.querySelector('.bubble');
        const rawText = bubble ? decodeHtmlEntities(bubble.getAttribute('data-original-text') || '') : '';
        const cleanSnippet = rawText.replace(/\s+/g, ' ').trim() || '[Media / Lampiran]';

        const item = document.createElement('div');
        item.className = 'pinned-drawer-item';
        item.onclick = () => scrollToPinnedMessage(msgId);

        const left = document.createElement('div');
        left.className = 'pinned-item-left';

        const roleTag = document.createElement('span');
        roleTag.className = 'pinned-role-tag';
        roleTag.textContent = role;

        const textSpan = document.createElement('span');
        textSpan.className = 'pinned-item-text';
        textSpan.textContent = cleanSnippet.slice(0, 120) + (cleanSnippet.length > 120 ? '...' : '');

        left.appendChild(roleTag);
        left.appendChild(textSpan);

        const unpinBtn = document.createElement('button');
        unpinBtn.type = 'button';
        unpinBtn.className = 'pinned-unpin-btn';
        unpinBtn.title = t('unpin_msg');
        unpinBtn.innerHTML = '<i class="ph ph-push-pin-slash"></i>';
        unpinBtn.onclick = (e) => {
            e.stopPropagation();
            const pinBtnInMsg = msgEl.querySelector('.pin-btn');
            if (pinBtnInMsg) {
                togglePinMessage(pinBtnInMsg);
            }
        };

        item.appendChild(left);
        item.appendChild(unpinBtn);
        listEl.appendChild(item);
    });
}

function togglePinnedDrawer(forceState = null) {
    const drawer = document.getElementById('pinned-drawer');
    if (!drawer) return;
    renderPinnedDrawer();
    if (typeof forceState === 'boolean') {
        drawer.classList.toggle('hidden', !forceState);
    } else {
        drawer.classList.toggle('hidden');
    }
}

function scrollToPinnedMessage(msgId) {
    if (!chatMessages) return;
    const target = chatMessages.querySelector(`.message[data-msg-id="${msgId}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('pin-jump-highlight');
    void target.offsetWidth;
    target.classList.add('pin-jump-highlight');
    setTimeout(() => target.classList.remove('pin-jump-highlight'), 1500);
}

function updateMemoryCount() {
    fetch('/api/memory-count')
        .then(res => res.json())
        .then(data => {
            if (memoryCount) memoryCount.textContent = data.count;
            if (sidebarMemoryCount) sidebarMemoryCount.textContent = `${data.count} ${t('facts_unit')}`;
        })
        .catch(err => console.error("Memory fetch error", err));
}

function updateTypingIndicatorAvatar() {
    if (!typingIndicator) return;
    const avatarEl = typingIndicator.querySelector('.avatar');
    if (!avatarEl) return;
    avatarEl.innerHTML = renderAvatarContent(aiProfile, 'S');
}

function updateTypingStatus(statusText) {
    if (!typingIndicator || !statusText) return;
    const textEl = typingIndicator.querySelector('#typing-status-text') || typingIndicator.querySelector('.typing-status-text');
    if (textEl) {
        textEl.textContent = statusText;
    }
}

function showTyping(show, statusText = null) {
    if (!typingIndicator) return;
    if (show) {
        updateTypingIndicatorAvatar();
        updateTypingStatus(statusText || t('status_thinking') || 'Shiro sedang berpikir...');
        typingIndicator.classList.remove('hidden');
        if (chatMessages && typingIndicator.parentElement !== chatMessages) {
            chatMessages.appendChild(typingIndicator);
        } else if (chatMessages) {
            // Pastikan selalu berada di elemen paling bawah
            chatMessages.appendChild(typingIndicator);
        }
        scrollToBottom(true, true);
    } else {
        typingIndicator.classList.add('hidden');
    }
}

function hasComposerDraftContent() {
    const hasText = Boolean(userInput && userInput.value.trim());
    return Boolean(
        hasText
        || attachedImages.length
        || attachedDocuments.length
        || attachedVideos.length
        || inFlightUploadsCount > 0
    );
}

function updateComposerSendButton() {
    if (!sendBtn) return;
    if (isActiveSessionGenerating()) {
        sendBtn.disabled = false;
        sendBtn.classList.add('is-queue-mode');
        if (hasComposerDraftContent()) {
            sendBtn.classList.remove('hidden');
            sendBtn.title = currentLang === 'en'
                ? 'Queue message (sends after Shiro finishes)'
                : 'Antrekan pesan (dikirim otomatis setelah Shiro selesai)';
        } else {
            sendBtn.classList.add('hidden');
        }
    } else {
        sendBtn.disabled = false;
        sendBtn.classList.remove('hidden', 'is-queue-mode');
        sendBtn.title = t('send_msg_tooltip') || 'Kirim pesan (Enter)';
    }
}

function toggleQueuedMessagesPanel() {
    queuedPanelCollapsed = !queuedPanelCollapsed;
    renderQueuedMessagesPanel();
}

function renderQueuedMessagesPanel() {
    const panel = document.getElementById('queued-messages-panel');
    if (!panel) return;
    const queuedMessages = getSessionQueue(activeSessionId);
    if (!Array.isArray(queuedMessages) || queuedMessages.length === 0) {
        panel.classList.add('hidden');
        panel.innerHTML = '';
        return;
    }

    panel.classList.remove('hidden');
    panel.classList.toggle('is-collapsed', queuedPanelCollapsed);

    const subtitleTxt = t('queued_subtitle');

    const itemsHTML = queuedMessages.map((qItem, idx) => {
        const qImgs = Array.isArray(qItem.images) ? qItem.images : [];
        const qDocs = Array.isArray(qItem.documents) ? qItem.documents : [];
        const qVids = Array.isArray(qItem.videos) ? qItem.videos : [];

        let mediaHTML = '';
        if (qImgs.length || qDocs.length || qVids.length) {
            const thumbs = qImgs.slice(0, 2).map((im, ti) => (
                `<img class="queued-item-thumb" src="${escapeHtml(im.dataUrl)}" alt="img-${ti + 1}">`
            )).join('');
            const extraImg = qImgs.length > 2 ? `<span class="queued-item-badge">+${qImgs.length - 2}</span>` : '';
            const docBadge = qDocs.length ? `<span class="queued-item-badge" title="${qDocs.length} berkas"><i class="ph ph-file-text"></i></span>` : '';
            const vidBadge = qVids.length ? `<span class="queued-item-badge" title="${qVids.length} video"><i class="ph ph-film-strip"></i></span>` : '';
            mediaHTML = `<div class="queued-item-media">${thumbs}${extraImg}${docBadge}${vidBadge}</div>`;
        }

        const attachSummaryParts = [];
        if (qDocs.length) attachSummaryParts.push(`${qDocs.length} file`);
        if (qImgs.length) attachSummaryParts.push(`${qImgs.length} img`);
        if (qVids.length) attachSummaryParts.push(`${qVids.length} video`);
        const attachMeta = attachSummaryParts.length
            ? `<div class="queued-item-meta">${escapeHtml(attachSummaryParts.join(' · '))}</div>`
            : '';

        const textPreview = (qItem.message || '').trim()
            || (attachSummaryParts.length ? `[${attachSummaryParts.join(' + ')}]` : '(Pesan kosong)');

        return `
            <div class="queued-item" data-queue-idx="${idx}">
                ${mediaHTML}
                <div class="queued-item-body">
                    <div class="queued-item-text">${escapeHtml(textPreview)}</div>
                    ${attachMeta}
                </div>
                <div class="queued-item-actions">
                    <button type="button" class="queued-act-btn" onclick="promoteQueuedMessage(${idx})" title="${currentLang === 'en' ? 'Send immediately (stops current run)' : 'Kirim sekarang (hentikan proses saat ini)'}">
                        <i class="ph ph-arrow-right"></i>
                    </button>
                    <button type="button" class="queued-act-btn" onclick="editQueuedMessage(${idx})" title="${currentLang === 'en' ? 'Edit in composer' : 'Ubah di kolom input'}">
                        <i class="ph ph-pencil-simple"></i>
                    </button>
                    <button type="button" class="queued-act-btn is-delete" onclick="removeQueuedMessage(${idx})" title="${currentLang === 'en' ? 'Remove from queue' : 'Hapus dari antrean'}">
                        <i class="ph ph-trash"></i>
                    </button>
                </div>
            </div>
        `;
    }).join('');

    panel.innerHTML = `
        <div class="queued-panel-header" onclick="toggleQueuedMessagesPanel()">
            <div class="queued-header-left">
                <span class="queued-title" data-i18n="queued_title">${escapeHtml(t('queued_title'))}</span>
                <span class="queued-count-badge">${queuedMessages.length}</span>
                <span class="queued-subtitle">${escapeHtml(subtitleTxt)}</span>
            </div>
            <i class="ph ph-caret-down queued-header-caret"></i>
        </div>
        <div class="queued-panel-list">${itemsHTML}</div>
    `;
}

function promoteQueuedMessage(idx) {
    const queuedMessages = getSessionQueue(activeSessionId);
    if (idx < 0 || idx >= queuedMessages.length) return;
    const [item] = queuedMessages.splice(idx, 1);
    renderQueuedMessagesPanel();
    const sid = activeSessionId;
    if (isActiveSessionGenerating()) {
        stopGeneration(sid);
        setTimeout(() => {
            sendMessage(item, sid);
        }, 120);
        return;
    }
    sendMessage(item, sid);
}

function editQueuedMessage(idx) {
    const queuedMessages = getSessionQueue(activeSessionId);
    if (idx < 0 || idx >= queuedMessages.length) return;
    const [item] = queuedMessages.splice(idx, 1);
    renderQueuedMessagesPanel();

    if (userInput) {
        userInput.value = item.message || '';
        adjustInputHeight();
        userInput.focus();
    }
    (item.images || []).forEach(im => setAttachedImage(im.dataUrl, im.name));
    (item.documents || []).forEach(doc => setAttachedDocument(doc));
    (item.videos || []).forEach(vid => setAttachedVideo(vid));
    updateComposerSendButton();
}

function removeQueuedMessage(idx) {
    const queuedMessages = getSessionQueue(activeSessionId);
    if (idx < 0 || idx >= queuedMessages.length) return;
    queuedMessages.splice(idx, 1);
    renderQueuedMessagesPanel();
}

async function enqueueCurrentComposer(targetSid = activeSessionId) {
    if (typeof activeUploadPromises !== 'undefined' && activeUploadPromises.length > 0) {
        if (status) {
            status.textContent = currentLang === 'en'
                ? 'Waiting for file upload to finish before queueing...'
                : 'Menunggu proses upload selesai lalu mengantrekan pesan...';
        }
        try {
            await Promise.allSettled([...activeUploadPromises]);
        } catch (_) {}
    }

    const msgText = userInput ? userInput.value.trim() : '';
    if (!msgText && !attachedImages.length && !attachedDocuments.length && !attachedVideos.length) {
        return;
    }

    const queuedMessages = getSessionQueue(targetSid || activeSessionId);
    queuedMessages.push({
        message: msgText,
        images: [...attachedImages],
        documents: [...attachedDocuments],
        videos: [...attachedVideos],
    });
    queuedPanelCollapsed = false;

    if (userInput) {
        userInput.value = '';
        adjustInputHeight();
    }
    clearAttachedImage();
    clearAttachedDocument();
    clearAttachedVideo();
    renderQueuedMessagesPanel();
    updateComposerSendButton();
    if (status) {
        status.textContent = currentLang === 'en'
            ? `Queued (${queuedMessages.length}) · Sends when Shiro finishes`
            : `Masuk antrean (${queuedMessages.length}) · Terkirim setelah Shiro selesai`;
    }
}

// Global input lock manager (tetap izinkan mengetik, upload file/gambar/video, & antrean selama AI bekerja)
function setInputLock(locked) {
    if (userInput) {
        userInput.disabled = false;
        userInput.removeAttribute('readonly');
        if (locked) {
            if (!userInput.dataset.prevPlaceholder) {
                userInput.dataset.prevPlaceholder = userInput.placeholder;
            }
            userInput.placeholder = currentLang === 'en'
                ? 'Write a follow-up or attach files to queue while Shiro responds...'
                : 'Ketik pesan lanjutan atau unggah berkas ke antrean selagi Shiro bekerja...';
        } else {
            userInput.placeholder = userInput.dataset.prevPlaceholder || t('input_placeholder') || 'Tulis pesan...';
        }
    }
    if (uploadDocBtn) uploadDocBtn.disabled = false;
    if (uploadImageBtn) uploadImageBtn.disabled = false;
    if (openCameraBtn) openCameraBtn.disabled = false;
    if (docFileInput) docFileInput.disabled = false;
    if (imageFileInput) imageFileInput.disabled = false;

    const lyraBtn = document.getElementById('lyra-tier-btn');
    if (lyraBtn) {
        lyraBtn.disabled = locked;
    }
    if (locked && typeof toggleLyraTierMenu === 'function') {
        toggleLyraTierMenu(false);
    }
    if (stopBtn) {
        if (locked) {
            stopBtn.classList.remove('hidden');
        } else {
            stopBtn.classList.add('hidden');
        }
    }

    const inputCard = document.querySelector('.input-card');
    if (inputCard) {
        if (locked) {
            inputCard.classList.add('is-loading');
        } else {
            inputCard.classList.remove('is-loading');
        }
    }
    const inputSection = document.querySelector('.input-section');
    if (inputSection) {
        if (locked) {
            inputSection.classList.add('is-generating');
        } else {
            inputSection.classList.remove('is-generating');
        }
    }
    updateComposerSendButton();
}

function startTriggerTimer() {
    clearTimeout(triggerTimer);
    triggerTimer = null;
    if (!roleplayEnabled) return;
    const naturalDelay = Math.floor(Math.random() * (240000 - 150000 + 1)) + 150000;
    
    triggerTimer = setTimeout(() => {
        if (!roleplayEnabled || isAnySessionRunning() || (userInput && userInput.value.trim().length > 0)) return; 
        const triggerSessionId = activeSessionId;

        fetch('/api/trigger', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'}
        })
        .then(res => res.json())
        .then(data => {
            if (roleplayEnabled && activeSessionId === triggerSessionId && data.reply && data.status !== 'idle') {
                addMessage('assistant', data.reply, null, null, null, null, null, null, data.assistant_message_id || null, false); 
            }
        })
        .catch(err => console.error("Trigger fetch error:", err));
    }, naturalDelay);
}

// Send message main function (isolated per session so switching chats never interrupts or blocks background runs)
async function sendMessage(overridePayload = null, explicitSessionId = null) {
    if (window.__shiroIsBanned) {
        if (typeof openTosBanModal === 'function') openTosBanModal();
        return;
    }
    if (window.__shiroSelectedModelLocked && typeof openLockedModelNoticeForActive === 'function') {
        openLockedModelNoticeForActive();
        return;
    }
    if (overridePayload && ((typeof Event !== 'undefined' && overridePayload instanceof Event) || typeof overridePayload !== 'object' || ('isTrusted' in overridePayload && !('message' in overridePayload)))) {
        overridePayload = null;
    }
    if (typeof explicitSessionId !== 'string') {
        explicitSessionId = null;
    }
    const targetSessionId = explicitSessionId || activeSessionId || 'default';
    if (!overridePayload && isSessionActivelyRunningLocally(targetSessionId)) {
        await enqueueCurrentComposer(targetSessionId);
        return;
    }

    const message = overridePayload
        ? String(overridePayload.message || '').trim()
        : (userInput ? userInput.value.trim() : '');
    const sendingImages = overridePayload
        ? [...(overridePayload.images || [])]
        : [...attachedImages];
    const sendingDocs = overridePayload
        ? [...(overridePayload.documents || [])]
        : [...attachedDocuments];
    const sendingVideos = overridePayload
        ? [...(overridePayload.videos || [])]
        : [...attachedVideos];
    const sendingMentions = overridePayload
        ? [...(overridePayload.mentions || [])]
        : (typeof activeAtMentions !== 'undefined' ? [...activeAtMentions] : []);
    const sendingSkills = overridePayload
        ? [...(overridePayload.skills || [])]
        : (typeof activeSlashSkills !== 'undefined' ? [...activeSlashSkills] : []);

    if (!overridePayload && (message.toLowerCase() === '/turbo' || message.toLowerCase() === '/default')) {
        const targetMode = message.toLowerCase() === '/turbo' ? 'auto_all' : 'ask';
        if (userInput) { userInput.value = ''; adjustInputHeight(); }
        if (typeof closeComposerAutocomplete === 'function') closeComposerAutocomplete();
        if (typeof setQuickSecurityMode === 'function') setQuickSecurityMode(targetMode);
        return;
    }

    if (typeof dismissContinueTaskBanner === 'function') dismissContinueTaskBanner();

    if (!message && !sendingImages.length && !sendingDocs.length && !sendingVideos.length) return;
    if (isSessionActivelyRunningLocally(targetSessionId)) {
        if (!overridePayload) return;
        stopGeneration(targetSessionId);
    }

    recentlyAbortedSessions.delete(targetSessionId);
    serverRunningSessions.delete(targetSessionId);

    clearTimeout(triggerTimer);
    unreadDoneSessions.delete(targetSessionId);

    const run = {
        sessionId: targetSessionId,
        sessionTitle: getSessionTitleById(targetSessionId),
        isRunning: true,
        aborted: false,
        abortController: new AbortController(),
        statusText: t('status_thinking'),
        serverStatusReceived: false,
        streamText: '',
        liveThoughtText: '',
        liveThoughtDuration: null,
        liveAgentSteps: [],
        liveArtifacts: [],
        activeAgentAction: null,
        activeAssistantImgUrl: null,
        userMsgEl: null,
        assistantMsgEl: null,
        assistantBubble: null,
        assistantTextEl: null,
        userMsgId: null,
        lastAgentTaskId: null,
        awaitingApproval: false,
        finalData: null,
        typingProgressInterval: null,
        hadError: false,
        errorText: ''
    };
    sessionRuns.set(targetSessionId, run);

    const isMounted = () => activeSessionId === targetSessionId;
    const syncRunTitle = (newTitle) => {
        if (!newTitle) return;
        run.sessionTitle = newTitle;
        const found = (currentSessionsData || []).find(s => s.id === targetSessionId);
        if (found) found.title = newTitle;
        let treeChanged = false;
        if (cachedProjectsTreeData) {
            if (Array.isArray(cachedProjectsTreeData.projects)) {
                for (const p of cachedProjectsTreeData.projects) {
                    const hit = Array.isArray(p.sessions) ? p.sessions.find(s => s.id === targetSessionId) : null;
                    if (hit && hit.title !== newTitle) {
                        hit.title = newTitle;
                        treeChanged = true;
                    }
                }
            }
            if (Array.isArray(cachedProjectsTreeData.pinned_sessions)) {
                const phit = cachedProjectsTreeData.pinned_sessions.find(s => s.id === targetSessionId);
                if (phit && phit.title !== newTitle) {
                    phit.title = newTitle;
                    treeChanged = true;
                }
            }
        }
        if (treeChanged && typeof renderProjectsTreeSessions === 'function') {
            renderProjectsTreeSessions();
        }
        if (isMounted()) {
            const norm = String(newTitle).trim().toLowerCase();
            if (norm && norm !== 'new chat' && norm !== 'chat baru' && norm !== 'new conversation') {
                document.title = `${newTitle} · ShiroHaru`;
            }
        }
    };

    if (isMounted()) {
        isUserScrolledUp = false;
        if (scrollBottomBtn) {
            scrollBottomBtn.classList.add('hidden');
            scrollBottomBtn.classList.remove('is-streaming');
        }
        setInputLock(true);
    }
    updateSidebarRunningIndicators();

    const sendingImage = sendingImages[0] || null;
    const currentImgUrl = sendingImage ? sendingImage.dataUrl : null;
    const sendingDoc = sendingDocs[0] || null;

    if (!overridePayload && isMounted()) {
        if (userInput) {
            userInput.value = '';
            adjustInputHeight();
        }
        clearAttachedImage();
        clearAttachedDocument();
        clearAttachedVideo();
        if (typeof clearComposerContextChips === 'function') clearComposerContextChips();
    }
    if (isMounted()) updateComposerSendButton();
    
    let displayMsg = message;
    if (!displayMsg) {
        const partsDesc = [];
        if (sendingVideos.length) partsDesc.push(`${sendingVideos.length} video (${sendingVideos.map(v => v.filename).join(', ')})`);
        if (sendingImages.length) partsDesc.push(`${sendingImages.length} gambar`);
        if (sendingDocs.length) partsDesc.push(`${sendingDocs.length} berkas (${sendingDocs.map(d => d.filename).slice(0, 4).join(', ')}${sendingDocs.length > 4 ? ', ...' : ''})`);
        displayMsg = `Kakak melampirkan ${partsDesc.join(' + ')}. Shiro, tolong pelajari semuanya ya!`;
    }
    
    if (isMounted()) {
        run.userMsgEl = addMessage(
            'user', 
            displayMsg, 
            currentImgUrl, 
            sendingDoc ? sendingDoc.filename : null,
            sendingDoc ? sendingDoc.url : null,
            sendingDoc ? sendingDoc.file_type : null,
            sendingDoc ? sendingDoc.text : null,
            null,
            null,
            false,
            {
                documents: sendingDocs,
                images: sendingImages.map(im => im.dataUrl),
                videos: sendingVideos,
            }
        );
        if (status) status.textContent = run.statusText;
        showTyping(true, run.statusText);
        if (pipelineNavDot) pipelineNavDot.classList.remove('hidden');
        startPipelineAnimation(displayMsg);
    }

    run.startedAt = Date.now();
    let elapsedSec = 0;
    run.typingProgressInterval = setInterval(() => {
        elapsedSec++;
        if (!run.isRunning) {
            clearInterval(run.typingProgressInterval);
            return;
        }
        if (isMounted() && run.assistantMsgEl) {
            const thTitle = run.assistantMsgEl.querySelector('.ag-thought-title');
            if (thTitle && run.assistantMsgEl.querySelector('.ag-thought-block.is-running')) {
                const { titleLabel } = _computeThoughtMetaLabels({
                    agent_steps: run.liveAgentSteps,
                    thought_content: run.liveThoughtText,
                    live_elapsed_sec: elapsedSec,
                    is_running: true
                });
                thTitle.textContent = titleLabel;
            }
        }
        if (run.serverStatusReceived) return;
        let nextMsg = null;
        if (elapsedSec === 4) {
            nextMsg = t('status_processing');
        } else if (elapsedSec === 8) {
            nextMsg = currentLang === 'en' ? `Working... (${elapsedSec}s)` : `Memproses... (${elapsedSec}d)`;
        }
        if (nextMsg) {
            run.statusText = nextMsg;
            if (isMounted()) {
                updateTypingStatus(nextMsg);
                if (status) status.textContent = nextMsg;
            }
        }
    }, 1000);

    try {
        const payload = { 
            message: message,
            session_id: targetSessionId,
            stream: true 
        };
        if (sendingMentions && sendingMentions.length) {
            payload.mentions = sendingMentions;
        }
        if (sendingSkills && sendingSkills.length) {
            payload.skills = sendingSkills;
        }
        const effectiveTier = activeLyraTier || (shiroProvidersState && shiroProvidersState.active_tier) || 'high';
        if (effectiveTier) {
            payload.lyra_tier = effectiveTier;
            const effortMap = { low: 'none', medium: 'low', high: 'medium', extra_high: 'high', ultra_high: 'max', orchestrator: 'auto' };
            payload.reasoning_effort = effortMap[effectiveTier] || 'medium';
            payload.include_reasoning = ['high', 'extra_high', 'ultra_high', 'orchestrator'].includes(effectiveTier);
            if (effectiveTier === 'orchestrator') {
                let capVal = '256k';
                try { capVal = localStorage.getItem('shiro_orchestrator_cap') || '256k'; } catch (_) {}
                payload.max_ctx_cap = capVal;
            }
        }
        const activeProvState = shiroProvidersState || {};
        const selectedModelId = activeProvState.active_model_id || 'gemini-flash';
        const selectedTierId = activeProvState.active_tier || activeLyraTier || 'ultra_high';
        const selectedVariantId = (activeProvState.model_variants && selectedModelId)
            ? (activeProvState.model_variants[selectedModelId] || null)
            : null;
        payload.model_id = selectedModelId;
        payload.tier = selectedTierId;
        if (selectedVariantId) payload.variant_id = selectedVariantId;
        if (sendingImages.length) {
            payload.image = sendingImages[0].dataUrl;
            payload.images = sendingImages.map(im => im.dataUrl);
        }
        if (sendingDocs.length) {
            payload.documents = sendingDocs.map(d => ({
                filename: d.filename,
                text: d.text,
                file_type: d.file_type,
                char_count: d.char_count,
                url: d.url
            }));
            payload.document_text = sendingDocs[0].text;
            payload.document_name = sendingDocs[0].filename;
        }
        if (sendingVideos.length) {
            payload.videos = sendingVideos.map(({ blobUrl, ...rest }) => rest);
        }

        const response = await fetch('/api/chat', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'text/event-stream, application/json'
            },
            body: JSON.stringify(payload),
            signal: run.abortController.signal
        });

        if (!response.ok) {
            let errorMsg = 'Gagal terhubung ke Shiro.';
            try {
                const errData = await response.json();
                if (errData.reply) {
                    if (isMounted()) {
                        showTyping(false);
                        addMessage('assistant', errData.reply);
                        if (status) status.textContent = t('status_ready');
                    }
                    return;
                }
                if (errData.error) errorMsg = errData.error;
            } catch (_) {}
            throw new Error(errorMsg);
        }

        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('text/event-stream')) {
            const reader = response.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            let lastRenderTime = 0;
            let lastThoughtRenderTime = 0;

            const upsertLiveStep = (stepObj) => {
                if (!stepObj || !stepObj.id) return;
                const idx = run.liveAgentSteps.findIndex(s => s.id === stepObj.id);
                if (idx >= 0) {
                    run.liveAgentSteps[idx] = { ...run.liveAgentSteps[idx], ...stepObj };
                } else {
                    run.liveAgentSteps.push(stepObj);
                }
            };

            const ensureAssistantMsgEl = (initialText = '') => {
                if (!isMounted()) return null;
                if (!run.assistantMsgEl || !document.body.contains(run.assistantMsgEl)) {
                    const seedContent = (initialText && String(initialText)) || run.streamText || '';
                    run.assistantMsgEl = addMessage(
                        'assistant',
                        seedContent,
                        run.activeAssistantImgUrl,
                        null,
                        null,
                        null,
                        null,
                        run.activeAgentAction,
                        run.finalData ? run.finalData.assistant_message_id : null,
                        false,
                        {
                            agent_steps: run.liveAgentSteps,
                            thought_content: run.liveThoughtText,
                            thought_duration_sec: run.liveThoughtDuration,
                            artifacts: run.liveArtifacts,
                            is_running: Boolean(run.liveAgentSteps.length || (run.liveThoughtText && run.liveThoughtText.trim())),
                            is_streaming_mount: true
                        }
                    );
                    if (run.assistantMsgEl) {
                        showTyping(false);
                        run.assistantBubble = run.assistantMsgEl.querySelector('.bubble');
                        run.assistantTextEl = run.assistantMsgEl.querySelector('.msg-text');
                    }
                }
                return run.assistantMsgEl;
            };

            const updateAssistantUI = (text, isDone = false) => {
                if (!isMounted()) return;
                const trimmedText = (text || '').trim();
                if (!run.assistantMsgEl || !document.body.contains(run.assistantMsgEl)) {
                    if (!trimmedText && !isDone) {
                        return;
                    }
                    ensureAssistantMsgEl(text);
                }
                if (run.assistantMsgEl && !run.assistantBubble) {
                    run.assistantBubble = run.assistantMsgEl.querySelector('.bubble');
                }
                if (run.assistantMsgEl && !run.assistantTextEl) {
                    run.assistantTextEl = run.assistantMsgEl.querySelector('.msg-text');
                }
                if (run.assistantBubble && (trimmedText || run.activeAssistantImgUrl || isDone)) {
                    run.assistantBubble.classList.remove('hidden');
                }
                if (!run.assistantTextEl && run.assistantBubble) {
                    let existingTextEl = run.assistantBubble.querySelector('.msg-text');
                    if (!existingTextEl) {
                        existingTextEl = document.createElement('div');
                        existingTextEl.className = 'msg-text';
                        run.assistantBubble.appendChild(existingTextEl);
                    }
                    run.assistantTextEl = existingTextEl;
                }
                if (run.assistantTextEl) {
                    const displayContent = text;

                    const prevScrollTop = chatViewport ? chatViewport.scrollTop : 0;
                    const distFromBottom = chatViewport ? (chatViewport.scrollHeight - chatViewport.scrollTop - chatViewport.clientHeight) : 0;
                    const isAtBottom = distFromBottom <= 60;

                    run.assistantTextEl.innerHTML = parseMessageContent(displayContent);
                    if (run.assistantBubble) {
                        run.assistantBubble.setAttribute('data-original-text', text);

                        if (run.activeAssistantImgUrl && !run.assistantBubble.querySelector('.chat-img-wrapper')) {
                            const jsImgUrl = run.activeAssistantImgUrl.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                            const imgWrap = document.createElement('div');
                            imgWrap.className = 'chat-img-wrapper';
                            imgWrap.onclick = () => openImageLightbox(jsImgUrl, 'Foto Lampiran Chat');
                            imgWrap.innerHTML = `<img src="${run.activeAssistantImgUrl}" class="chat-img-attachment" alt="Foto Visual" loading="lazy">`;
                            run.assistantBubble.prepend(imgWrap);
                        }
                    }

                    if (chatViewport) {
                        if (isUserScrolledUp) {
                            isProgrammaticScroll = true;
                            chatViewport.scrollTop = prevScrollTop;
                            if (scrollBottomBtn) {
                                scrollBottomBtn.classList.remove('hidden');
                                scrollBottomBtn.classList.add('is-streaming');
                            }
                        } else if (isAtBottom || !isDone) {
                            isProgrammaticScroll = true;
                            chatViewport.scrollTop = chatViewport.scrollHeight;
                        }
                    }
                }
            };

            const processSseLine = (line) => {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith(':')) {
                    return;
                }
                if (trimmed.startsWith('data:')) {
                    const jsonStr = trimmed.slice(5).trim();
                    if (!jsonStr) return;
                    try {
                        const evData = JSON.parse(jsonStr);
                        if (evData.type === 'init') {
                            run.userMsgId = evData.user_message_id || run.userMsgId;
                            if (evData.run_id) run.runId = evData.run_id;
                            if (evData.session_title) syncRunTitle(evData.session_title);
                            if (isMounted() && run.userMsgEl && evData.user_message_id) {
                                run.userMsgEl.dataset.msgId = evData.user_message_id;
                            }
                        } else if (evData.type === 'task_interrupted') {
                            if (evData.can_continue && typeof showContinueTaskBanner === 'function') {
                                showContinueTaskBanner(evData.reason || 'Tugas terhenti. Klik Continue Task untuk melanjutkan dari langkah terakhir.');
                            }
                        } else if (evData.type === 'status') {
                            if (evData.status) {
                                run.serverStatusReceived = true;
                                run.statusText = evData.status;
                                if (isMounted()) {
                                    updateTypingStatus(evData.status);
                                    if (status) status.textContent = evData.status;
                                }
                            }
                        } else if (evData.type === 'agent_trace_step') {
                            if (evData.step) {
                                run.serverStatusReceived = true;
                                upsertLiveStep(evData.step);
                                if (evData.step.title) {
                                    run.statusText = evData.step.title + '...';
                                }
                                if (isMounted()) {
                                    ensureAssistantMsgEl();
                                    syncAgThoughtInMsg(run.assistantMsgEl, {
                                        agent_steps: run.liveAgentSteps,
                                        thought_content: run.liveThoughtText,
                                        thought_duration_sec: run.liveThoughtDuration,
                                        is_running: true
                                    });
                                    if (evData.step.title && status) {
                                        status.textContent = evData.step.title + '...';
                                    }
                                    scrollToBottom(false);
                                }
                            }
                        } else if (evData.type === 'thought') {
                            run.serverStatusReceived = true;
                            run.liveThoughtText += (evData.token || '');
                            if (isMounted()) {
                                ensureAssistantMsgEl();
                                const nowTh = Date.now();
                                if (nowTh - lastThoughtRenderTime > 55) {
                                    lastThoughtRenderTime = nowTh;
                                    syncAgThoughtInMsg(run.assistantMsgEl, {
                                        agent_steps: run.liveAgentSteps,
                                        thought_content: run.liveThoughtText,
                                        thought_duration_sec: run.liveThoughtDuration,
                                        is_running: true
                                    });
                                    scrollToBottom(false);
                                }
                            }
                        } else if (evData.type === 'thought_done') {
                            if (evData.duration_sec !== undefined) {
                                run.liveThoughtDuration = evData.duration_sec;
                            }
                            if (isMounted() && run.assistantMsgEl) {
                                syncAgThoughtInMsg(run.assistantMsgEl, {
                                    agent_steps: run.liveAgentSteps,
                                    thought_content: run.liveThoughtText,
                                    thought_duration_sec: run.liveThoughtDuration,
                                    is_running: true
                                });
                            }
                        } else if (evData.type === 'artifacts') {
                            if (Array.isArray(evData.artifacts) && evData.artifacts.length) {
                                run.liveArtifacts = evData.artifacts;
                                if (isMounted()) {
                                    ensureAssistantMsgEl();
                                    syncArtifactsInMsg(run.assistantMsgEl, run.liveArtifacts);
                                    scrollToBottom(false);
                                }
                            }
                        } else if (evData.type === 'browser_cmd') {
                            if (typeof executeEmbeddedBrowserCommand === 'function') {
                                executeEmbeddedBrowserCommand(evData.cmd_id, evData.action, evData.args);
                            }
                        } else if (evData.type === 'files_changed') {
                            if (isMounted() && typeof renderChangedFilesBar === 'function') renderChangedFilesBar(evData);
                        } else if (evData.type === 'bg_task_update') {
                            if (typeof renderBackgroundTasksList === 'function') renderBackgroundTasksList(evData.tasks || []);
                        } else if (evData.type === 'checkpoint_saved') {
                            if (typeof applyCheckpointBannerState === 'function') applyCheckpointBannerState(evData.checkpoint);
                            if (isMounted() && typeof refreshBrainState === 'function') refreshBrainState(activeSessionId);
                        } else if (evData.type === 'project_created') {
                            if (typeof loadProjectsList === 'function') loadProjectsList();
                            if (typeof loadAgentSettings === 'function') loadAgentSettings();
                            if (typeof refreshWorkspaceTree === 'function') refreshWorkspaceTree();
                            if (evData.active_project?.name) showToast(`Project aktif: ${evData.active_project.name}`);
                        } else if (evData.type === 'plan_ready') {
                            run.latestPlanReady = evData.plan_ready;
                            if (isMounted() && typeof renderPlanVerificationCard === 'function') {
                                renderPlanVerificationCard(evData.plan_ready);
                            }
                        } else if (evData.type === 'agent_plan') {
                            run.lastAgentTaskId = evData.task_id;
                            run.latestPlan = evData.plan;
                            run.latestPendingAction = null;
                            run.statusText = 'Rencana siap · Memulai eksekusi...';
                            if (isMounted()) {
                                createOrUpdateAgentWorkspaceCard(evData.task_id, evData.plan, null, null);
                                updateTypingStatus(run.statusText);
                            }
                        } else if (evData.type === 'agent_step') {
                            run.lastAgentTaskId = evData.task_id;
                            run.latestPlan = evData.plan;
                            run.latestAgentStepEvent = evData;
                            run.statusText = `Langkah ${evData.step_index}: ${evData.tool} (${evData.status})...`;
                            if (isMounted()) {
                                createOrUpdateAgentWorkspaceCard(evData.task_id, evData.plan, evData, null);
                                updateTypingStatus(run.statusText);
                            }
                        } else if (evData.type === 'chat_attachments') {
                            if (Array.isArray(evData.attachments) && evData.attachments.length > 0) {
                                if (!Array.isArray(run.liveAttachments)) run.liveAttachments = [];
                                run.liveAttachments.push(...evData.attachments);
                                if (isMounted()) {
                                    if (!run.assistantMsgEl) {
                                        run.assistantMsgEl = addMessage('assistant', evData.text || '', null, null, null, null, null, null, null, false, { attachments: evData.attachments, is_streaming_mount: true });
                                        if (run.assistantMsgEl) {
                                            run.assistantBubble = run.assistantMsgEl.querySelector('.bubble');
                                            run.assistantTextEl = run.assistantMsgEl.querySelector('.msg-text');
                                        }
                                    } else {
                                        appendAttachmentsToMessageEl(run.assistantMsgEl, evData.attachments);
                                    }
                                    scrollToBottom(false);
                                }
                            }
                        } else if (evData.type === 'ask_user_prompt') {
                            if (isMounted()) {
                                renderAskUserPromptCard(evData.question, evData.options || []);
                            }
                        } else if (evData.type === 'browser_target_status') {
                            if (typeof syncBrowserCdpBadge === 'function') syncBrowserCdpBadge(evData);
                        } else if (evData.type === 'approval_required') {
                            run.awaitingApproval = true;
                            run.lastAgentTaskId = evData.task_id;
                            run.latestPlan = evData.plan;
                            run.latestPendingAction = evData.pending_action;
                            run.statusText = 'Menunggu persetujuan Anda...';
                            if (isMounted()) {
                                createOrUpdateAgentWorkspaceCard(evData.task_id, evData.plan, null, evData.pending_action);
                                if (status) status.textContent = run.statusText;
                                updateTypingStatus('Menunggu persetujuan pengguna...');
                            }
                        } else if (evData.type === 'reset_stream') {
                            run.streamText = '';
                            if (isMounted() && run.assistantTextEl) {
                                run.assistantTextEl.innerHTML = '';
                            }
                        } else if (evData.type === 'agent_action') {
                            run.activeAgentAction = evData.agent_action;
                            if (run.activeAgentAction && run.activeAgentAction.image_url) {
                                run.activeAssistantImgUrl = run.activeAgentAction.image_url;
                            }
                            const toolTitle = run.activeAgentAction ? (run.activeAgentAction.tool || 'eksekusi') : 'eksekusi';
                            run.statusText = `Selesai menjalankan ${toolTitle} · Menyusun jawaban...`;
                            if (isMounted()) {
                                if (run.assistantMsgEl && run.activeAgentAction) {
                                    syncWebSourcesInMsg(run.assistantMsgEl, run.activeAgentAction);
                                }
                                updateTypingStatus(run.statusText);
                            }
                        } else if (evData.type === 'token') {
                            const chunkTok = evData.token || '';
                            const isFirstVisible = !run.streamText && Boolean(chunkTok.trim());
                            if (isFirstVisible) {
                                run.statusText = t('status_typing');
                                if (isMounted() && status) status.textContent = run.statusText;
                                if (isMounted() && run.assistantMsgEl) {
                                    const thBlk = run.assistantMsgEl.querySelector('.ag-thought-block');
                                    if (thBlk && thBlk.dataset.userToggled !== 'true') {
                                        thBlk.classList.remove('is-open');
                                    }
                                }
                            }
                            run.streamText += chunkTok;
                            if (isMounted()) {
                                const now = Date.now();
                                if (now - lastRenderTime > 35) {
                                    lastRenderTime = now;
                                    updateAssistantUI(run.streamText, false);
                                }
                            }
                        } else if (evData.type === 'error') {
                            console.warn('[Stream Error Event]:', evData.error);
                            run.hadError = true;
                            const errMsg = evData.error || 'Terjadi gangguan koneksi pada server.';
                            if (evData.llm_error && typeof handleLlmErrorAction === 'function') {
                                handleLlmErrorAction(evData.llm_error);
                            }
                            run.errorText = errMsg;
                            if (run.lastAgentTaskId && isMounted()) {
                                createOrUpdateAgentWorkspaceCard(run.lastAgentTaskId, null, null, null, 'failed');
                            }
                            if (!run.streamText) {
                                run.streamText = `Error: ${errMsg}`;
                            } else {
                                run.streamText += `\n\n(Error: ${errMsg})`;
                            }
                            if (isMounted()) updateAssistantUI(run.streamText, false);
                        } else if (evData.type === 'done') {
                            run.doneReceived = true;
                            run.finalData = evData;
                            if (evData.can_continue && typeof showContinueTaskBanner === 'function') {
                                showContinueTaskBanner('Batas langkah atau gangguan sementara tercapai. Klik Continue Task untuk melanjutkan.');
                            } else if (evData.status === 'completed' && !evData.can_continue && typeof dismissContinueTaskBanner === 'function') {
                                dismissContinueTaskBanner();
                            }
                            if (evData.status && run.lastAgentTaskId && isMounted()) {
                                const resolvedCardStatus = (evData.status === 'error' || run.hadError)
                                    ? 'failed'
                                    : (evData.status === 'rejected' ? 'rejected' : 'completed');
                                createOrUpdateAgentWorkspaceCard(run.lastAgentTaskId, evData.plan || null, null, null, resolvedCardStatus);
                            }
                            if (evData.quota && typeof renderUsageQuotaUI === 'function') {
                                renderUsageQuotaUI(evData.quota);
                            }
                            if (evData.session_title) syncRunTitle(evData.session_title);
                            if (evData.reply && !run.streamText) {
                                run.streamText = evData.reply;
                            }
                            if (evData.assistant_image_url) {
                                run.activeAssistantImgUrl = evData.assistant_image_url;
                            }
                            if (evData.agent_action) {
                                run.activeAgentAction = evData.agent_action;
                            }
                            if (evData.thought_content) {
                                run.liveThoughtText = evData.thought_content;
                            }
                            if (evData.thought_duration_sec !== undefined && evData.thought_duration_sec !== null) {
                                run.liveThoughtDuration = evData.thought_duration_sec;
                            } else if (evData.elapsed_ms !== undefined && evData.elapsed_ms !== null) {
                                run.liveThoughtDuration = Math.max(1, Math.round(evData.elapsed_ms / 1000));
                            } else if (run.startedAt) {
                                run.liveThoughtDuration = Math.max(1, Math.round((Date.now() - run.startedAt) / 1000));
                            }
                            if (Array.isArray(evData.agent_steps) && evData.agent_steps.length) {
                                run.liveAgentSteps = evData.agent_steps;
                            }
                            if (Array.isArray(evData.artifacts) && evData.artifacts.length) {
                                run.liveArtifacts = evData.artifacts;
                            }
                        }
                    } catch (errParse) {
                        console.warn('[Stream JSON Parse Error]:', errParse, jsonStr);
                    }
                }
            };

            const STREAM_IDLE_TIMEOUT_MS = 120000;
            const readWithIdleTimeout = () => new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    reject(new Error('Koneksi streaming terhenti terlalu lama (timeout).'));
                }, STREAM_IDLE_TIMEOUT_MS);
                reader.read().then(
                    (res) => { clearTimeout(timer); resolve(res); },
                    (err) => { clearTimeout(timer); reject(err); }
                );
            });

            while (true) {
                if (run.doneReceived) {
                    try { reader.cancel().catch(() => {}); } catch (_) {}
                    break;
                }
                const { done, value } = await readWithIdleTimeout();
                if (done) {
                    buffer += decoder.decode();
                    if (buffer && buffer.trim()) {
                        for (const remLine of buffer.split('\n')) {
                            processSseLine(remLine);
                        }
                    }
                    buffer = '';
                    break;
                }

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();

                for (const line of lines) {
                    processSseLine(line);
                    if (run.doneReceived) break;
                }
                if (run.doneReceived) {
                    try { reader.cancel().catch(() => {}); } catch (_) {}
                    break;
                }
            }

            if (run.typingProgressInterval) clearInterval(run.typingProgressInterval);
            if (isMounted()) showTyping(false);

            if (run.awaitingApproval && !run.streamText && !run.finalData) {
                if (isMounted()) {
                    clearPipelineSimulation();
                    if (status) status.textContent = 'Menunggu persetujuan Anda...';
                    scrollToBottom(true);
                }
                return;
            }
            if (run.finalData && run.finalData.reply && run.finalData.reply.trim()) {
                run.streamText = run.finalData.reply.trim();
            } else if (!run.streamText && run.finalData && run.finalData.reply) {
                run.streamText = run.finalData.reply;
            }
            if (!run.streamText) {
                run.hadError = true;
                run.streamText = 'Maaf, server tidak memberikan respons lengkap (koneksi terputus atau gagal memuat jawaban).';
            }
            if (isMounted()) {
                if (run.lastAgentTaskId) {
                    createOrUpdateAgentWorkspaceCard(run.lastAgentTaskId, (run.finalData && run.finalData.plan) || null, null, null, (run.finalData && run.finalData.status) || 'completed');
                }
                if (run.finalData && run.finalData.changed_files && typeof renderChangedFilesBar === 'function') {
                    renderChangedFilesBar(run.finalData.changed_files);
                }
                updateAssistantUI(run.streamText, true);
                if (run.assistantMsgEl) {
                    if (run.liveAgentSteps.length || (run.liveThoughtText && run.liveThoughtText.trim())) {
                        run.liveAgentSteps = run.liveAgentSteps.map(s => s.status === 'running' ? { ...s, status: 'done' } : s);
                        syncAgThoughtInMsg(run.assistantMsgEl, {
                            agent_steps: run.liveAgentSteps,
                            thought_content: run.liveThoughtText,
                            thought_duration_sec: run.liveThoughtDuration,
                            is_running: false,
                            force_open: false
                        });
                    } else {
                        run.assistantMsgEl.querySelectorAll('.ag-thought-block').forEach(el => el.remove());
                    }
                    const finalActionObj = (run.finalData && run.finalData.agent_action) || run.activeAgentAction;
                    if (finalActionObj) {
                        syncWebSourcesInMsg(run.assistantMsgEl, finalActionObj);
                    }
                    if (run.liveArtifacts && run.liveArtifacts.length) {
                        syncArtifactsInMsg(run.assistantMsgEl, run.liveArtifacts);
                    }
                    if (run.liveAttachments && run.liveAttachments.length && typeof appendAttachmentsToMessageEl === 'function') {
                        appendAttachmentsToMessageEl(run.assistantMsgEl, run.liveAttachments);
                    }
                    if (run.finalData && run.finalData.orchestrator_decision && typeof renderOrchestratorDecisionPill === 'function') {
                        renderOrchestratorDecisionPill(run.assistantMsgEl, run.finalData.orchestrator_decision);
                    }
                    if (run.finalData && run.finalData.assistant_message_id) {
                        run.assistantMsgEl.dataset.msgId = run.finalData.assistant_message_id;
                    }
                    if (run.finalData && run.finalData.assistant_image_url) {
                        let bubble = run.assistantMsgEl.querySelector('.bubble');
                        if (bubble && !bubble.querySelector('.chat-img-wrapper')) {
                            const jsImgUrl = run.finalData.assistant_image_url.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                            const imgWrap = document.createElement('div');
                            imgWrap.className = 'chat-img-wrapper';
                            imgWrap.onclick = () => openImageLightbox(jsImgUrl, 'Foto Lampiran Chat');
                            imgWrap.innerHTML = `<img src="${run.finalData.assistant_image_url}" class="chat-img-attachment" alt="Foto Visual" loading="lazy">`;
                            bubble.prepend(imgWrap);
                        }
                    }
                    if (typeof hljs !== 'undefined') {
                        run.assistantMsgEl.querySelectorAll('pre code[class*="language-"]').forEach(block => {
                            try { hljs.highlightElement(block); } catch (_) {}
                        });
                    }
                    if (typeof mermaid !== 'undefined') {
                        run.assistantMsgEl.querySelectorAll('.mermaid-container').forEach(async (container) => {
                            const rawSource = container.querySelector('.mermaid-raw-source');
                            const renderTarget = container.querySelector('.mermaid-diagram-render');
                            if (rawSource && renderTarget) {
                                const code = rawSource.textContent.trim();
                                const renderId = `diag_${Date.now()}_${Math.floor(Math.random()*10000)}`;
                                try {
                                    const { svg } = await mermaid.render(renderId, code);
                                    renderTarget.innerHTML = svg;
                                } catch (_) {
                                    renderTarget.innerHTML = `<div class="mermaid-error"><i class="ph ph-warning"></i> Diagram tidak valid. Pilih "Lihat kode" untuk melihat sintaks aslinya.</div>`;
                                }
                            }
                        });
                    }
                }
                clearPipelineSimulation();
                syncQuickCodeDownloadsInMsg(run.assistantMsgEl);
                updateQuickFilesBadge();
                if (run.finalData && run.finalData.pipeline_trace) {
                    activePipelineTrace = run.finalData.pipeline_trace;
                    renderModalPipeline(activePipelineTrace);
                }
            }

            if (run.finalData && run.finalData.session_title) {
                syncRunTitle(run.finalData.session_title);
            }
            if (!isMounted()) {
                unreadDoneSessions.add(targetSessionId);
            }
            showSessionDoneNotification({
                sessionId: targetSessionId,
                sessionTitle: run.sessionTitle || getSessionTitleById(targetSessionId),
                isError: run.hadError,
                errorText: run.errorText
            });

            updateMemoryCount();
            await loadSessions();
            if (isMounted() && status) status.textContent = t('status_ready');
            startTriggerTimer();

        } else {
            // Non-streaming fallback
            const data = await response.json();
            if (data.session_title) syncRunTitle(data.session_title);
            if (isMounted()) {
                if (run.userMsgEl && data.user_message_id) {
                    run.userMsgEl.dataset.msgId = data.user_message_id;
                }
                showTyping(false);
                const assistantImg = data.assistant_image_url || null;
                addMessage(
                    'assistant',
                    data.reply || 'Maaf, server tidak memberikan jawaban teks.',
                    assistantImg,
                    null,
                    null,
                    null,
                    null,
                    data.agent_action,
                    data.assistant_message_id || null,
                    false,
                    {
                        thought_content: data.thought_content || null,
                        thought_duration_sec: data.thought_duration_sec ?? null,
                        agent_steps: data.agent_steps || [],
                        artifacts: data.artifacts || [],
                        is_running: false
                    }
                );
                clearPipelineSimulation();
                if (data.pipeline_trace) {
                    activePipelineTrace = data.pipeline_trace;
                    renderModalPipeline(activePipelineTrace);
                }
                if (status) status.textContent = t('status_ready');
            } else {
                unreadDoneSessions.add(targetSessionId);
            }

            showSessionDoneNotification({
                sessionId: targetSessionId,
                sessionTitle: run.sessionTitle || getSessionTitleById(targetSessionId),
                isError: false
            });
            updateMemoryCount(); 
            await loadSessions();
            startTriggerTimer(); 
        }

    } catch (error) {
        if (run.typingProgressInterval) {
            clearInterval(run.typingProgressInterval);
        }
        if (isMounted()) clearPipelineSimulation();
        if (error.name === 'AbortError') {
            run.aborted = true;
            console.log('Request stopped by user for session:', targetSessionId);
            if (isMounted()) {
                showTyping(false);
                if (status) status.textContent = t('status_stopped');
                const lastAssistantMsg = run.assistantMsgEl || (chatMessages ? chatMessages.querySelector('.message.assistant:last-child') : null);
                if (lastAssistantMsg) {
                    const runningThought = lastAssistantMsg.querySelector('.ag-thought-block.is-running');
                    if (runningThought) {
                        const hasStepsOrText = Boolean(runningThought.querySelector('.ag-trace-step') || runningThought.querySelector('.ag-thought-reasoning'));
                        if (!hasStepsOrText) {
                            runningThought.remove();
                        } else {
                            runningThought.classList.remove('is-running');
                            runningThought.classList.add('is-done');
                            runningThought.querySelectorAll('.ph-spinner, .ag-spinner-ring').forEach(ic => {
                                const sp = document.createElement('i');
                                sp.className = 'ph ph-sparkle';
                                ic.replaceWith(sp);
                            });
                            const titleSp = runningThought.querySelector('.ag-thought-title');
                            if (titleSp) titleSp.textContent = 'Analysis stopped';
                        }
                    }
                    const lastBubble = lastAssistantMsg.querySelector('.bubble');
                    if (lastBubble && lastBubble.classList.contains('hidden')) {
                        lastBubble.classList.remove('hidden');
                        const mt = lastBubble.querySelector('.msg-text');
                        if (mt && !mt.textContent.trim()) {
                            mt.innerHTML = parseMessageContent('*Respons dihentikan oleh pengguna.*');
                        }
                    }
                } else {
                    addMessage('assistant', '*Respons dihentikan oleh pengguna.*');
                }
                if (lastAssistantMsg && typeof hljs !== 'undefined') {
                    lastAssistantMsg.querySelectorAll('pre code[class*="language-"]').forEach(block => {
                        try { hljs.highlightElement(block); } catch (_) {}
                    });
                }
            }
            try {
                updateMemoryCount();
                loadSessions();
            } catch (_) {}
        } else {
            console.error('Error:', error);
            run.hadError = true;
            run.errorText = error.message || 'Gagal terhubung ke server.';
            if (isMounted()) {
                showTyping(false);
                addErrorMessage(run.errorText, {
                    message: displayMsg,
                    images: sendingImages,
                    documents: sendingDocs,
                    videos: sendingVideos,
                    mentions: sendingMentions,
                    skills: sendingSkills,
                });
                if (typeof showContinueTaskBanner === 'function') {
                    showContinueTaskBanner(`Terhenti karena gangguan (${run.errorText.slice(0, 80)}). Anda dapat melanjutkan tugas dari langkah terakhir.`);
                }
                if (status) status.textContent = t('status_ready');
            } else {
                unreadDoneSessions.add(targetSessionId);
            }
            showSessionDoneNotification({
                sessionId: targetSessionId,
                sessionTitle: run.sessionTitle || getSessionTitleById(targetSessionId),
                isError: true,
                errorText: run.errorText
            });
        }
    } finally {
        if (run.typingProgressInterval) {
            clearInterval(run.typingProgressInterval);
        }
        run.isRunning = false;
        if (sessionRuns.get(targetSessionId) === run) {
            sessionRuns.delete(targetSessionId);
        }
        serverRunningSessions.delete(targetSessionId);
        detachRunDOMRefs(run);
        updateSidebarRunningIndicators();

        if (isMounted()) {
            clearPipelineSimulation();
            if (pipelineNavDot) pipelineNavDot.classList.add('hidden');
            if (scrollBottomBtn) {
                scrollBottomBtn.classList.remove('is-streaming');
                updateScrollBottomBtnVisibility();
            }
            setInputLock(isActiveSessionGenerating());
        }

        const qForSession = getSessionQueue(targetSessionId);
        if (!run.aborted && qForSession.length > 0) {
            const nextQueued = qForSession.shift();
            if (isMounted()) renderQueuedMessagesPanel();
            setTimeout(() => {
                sendMessage(nextQueued, targetSessionId);
            }, 80);
        } else if (isMounted() && userInput) {
            userInput.focus();
        }
    }
}

function stopGeneration(targetSessionId = activeSessionId) {
    const sid = (typeof targetSessionId === 'string' && targetSessionId) ? targetSessionId : (activeSessionId || 'default');
    recentlyAbortedSessions.set(sid, Date.now());
    serverRunningSessions.delete(sid);
    const run = sessionRuns.get(sid);
    const activeRunId = run?.runId || null;
    if (run) {
        run.aborted = true;
        run.isRunning = false;
        if (run.abortController) {
            run.abortController.abort();
        }
    }
    fetch('/api/chat/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sid, ...(activeRunId ? { run_id: activeRunId } : {}) }),
    })
        .then(r => r.ok ? r.json() : null)
        .then(d => {
            if (d && Array.isArray(d.tasks) && typeof renderBackgroundTasksList === 'function') {
                renderBackgroundTasksList(d.tasks);
            }
        })
        .catch(() => {});
    updateSidebarRunningIndicators();
    if (sid === activeSessionId) {
        setInputLock(false);
        showTyping(false);
        if (status) status.textContent = t('status_stopped');
    }
}

// ==========================================================================
// In-App Modern Confirmation Dialog System (Zero native alert/confirm popups)
// ==========================================================================
let pendingConfirmResolve = null;

function showConfirmDialog({
    title = 'Konfirmasi Tindakan',
    subtitle = 'Tindakan ini tidak dapat dibatalkan',
    message = 'Apakah Anda yakin ingin melanjutkan tindakan ini?',
    notes = [],
    confirmText = 'Lanjutkan',
    cancelText = 'Batal',
    isDanger = true,
    icon = 'ph-warning'
} = {}) {
    return new Promise((resolve) => {
        if (typeof pendingConfirmResolve === 'function') {
            pendingConfirmResolve(false);
            pendingConfirmResolve = null;
        }
        pendingConfirmResolve = resolve;

        const modal = document.getElementById('confirm-modal');
        const titleEl = document.getElementById('confirm-modal-title');
        const subEl = document.getElementById('confirm-modal-subtitle');
        const msgEl = document.getElementById('confirm-modal-msg');
        const notesEl = document.getElementById('confirm-modal-notes');
        const badgeEl = document.getElementById('confirm-modal-badge');
        const iconEl = document.getElementById('confirm-modal-icon');
        const okBtn = document.getElementById('confirm-modal-ok-btn');
        const cancelBtn = document.getElementById('confirm-modal-cancel-btn');

        if (!modal) {
            resolve(false);
            return;
        }

        if (titleEl) titleEl.textContent = title;
        if (subEl) subEl.textContent = subtitle;
        if (msgEl) msgEl.textContent = message;

        if (badgeEl) {
            badgeEl.className = isDanger ? 'confirm-icon-badge is-danger' : 'confirm-icon-badge is-info';
        }
        if (iconEl) {
            iconEl.className = `ph ${icon}`;
        }
        if (okBtn) {
            okBtn.textContent = confirmText;
            okBtn.className = isDanger ? 'btn-danger-confirm' : 'btn-primary';
        }
        if (cancelBtn) {
            cancelBtn.textContent = cancelText;
        }

        if (notesEl) {
            if (notes && notes.length > 0) {
                notesEl.innerHTML = notes.map(n => `
                    <div class="confirm-note-item">
                        <i class="ph ph-info"></i>
                        <span>${escapeHtml(n)}</span>
                    </div>
                `).join('');
                notesEl.classList.remove('hidden');
            } else {
                notesEl.innerHTML = '';
                notesEl.classList.add('hidden');
            }
        }

        modal.classList.remove('hidden');
    });
}

function resolveConfirmDialog(confirmed) {
    const modal = document.getElementById('confirm-modal');
    if (modal) modal.classList.add('hidden');
    if (typeof pendingConfirmResolve === 'function') {
        const res = pendingConfirmResolve;
        pendingConfirmResolve = null;
        res(Boolean(confirmed));
    }
}

function handleConfirmBackdropClick(e) {
    if (e.target && e.target.id === 'confirm-modal') {
        resolveConfirmDialog(false);
    }
}

async function resetMemory() {
    const isEnglish = currentLang === 'en';
    const confirmed = await showConfirmDialog({
        title: isEnglish ? 'Clear conversation history?' : 'Lupakan percakapan?',
        subtitle: isEnglish ? 'Active session memory reset' : 'Reset riwayat sesi aktif',
        message: isEnglish 
            ? 'Clear all previous messages in this active chat window?' 
            : 'Lupakan semua percakapan sebelumnya dan mulai kembali dari pesan awal?',
        notes: isEnglish ? [
            'Chat bubbles in the active window will be cleared.',
            'Long-term learned facts in settings memory will remain intact.'
        ] : [
            'Semua pesan pada jendela obrolan aktif akan dibersihkan.',
            'Memori fakta jangka panjang Shiro tetap tersimpan aman di pengaturan.'
        ],
        confirmText: isEnglish ? 'Clear' : 'Lupakan',
        cancelText: isEnglish ? 'Cancel' : 'Batal',
        isDanger: true,
        icon: 'ph-trash'
    });

    if (!confirmed) return;

    const originalIcon = resetBtn.innerHTML;
    resetBtn.innerHTML = '<i class="ph ph-spinner ph-spin"></i>';

    try {
        const response = await fetch('/api/reset', { method: 'POST' });
        const data = await response.json();
        
        if (data.success) {
            clearAttachedDocument();
            clearAttachedImage();
            clearAttachedVideo();
            stopGeneration(activeSessionId);
            sessionQueues.delete(activeSessionId);
            unreadDoneSessions.delete(activeSessionId);
            dismissSessionDoneNotifications(activeSessionId);
            renderQueuedMessagesPanel();
            updateComposerSendButton();
            chatMessages.innerHTML = '';
            if (typeof syncChatHeroVisibility === 'function') syncChatHeroVisibility(false);
            renderPinnedDrawer();
            updateMemoryCount();
            await loadSessions();
            status.textContent = t('status_ready');
        }
    } catch (error) {
        console.error('Error:', error);
        status.textContent = 'Error';
    } finally {
        resetBtn.innerHTML = originalIcon;
    }
}

function renderMessagesList(messages) {
    if (!chatMessages) return;
    chatMessages.innerHTML = '';
    const validMessages = (messages || []).filter(msg => {
        const hasContent = msg.content !== null && msg.content !== undefined && String(msg.content).trim().length > 0;
        const hasArtifacts = (Array.isArray(msg.artifacts) && msg.artifacts.length > 0) || (Array.isArray(msg.attachments) && msg.attachments.length > 0);
        const hasMultiMedia = (Array.isArray(msg.images) && msg.images.length > 0)
            || (Array.isArray(msg.videos) && msg.videos.length > 0)
            || (Array.isArray(msg.documents) && msg.documents.length > 0);
        return Boolean(hasContent || msg.image || msg.document_name || msg.document_text || hasArtifacts || hasMultiMedia);
    });
    if (validMessages.length > 0) {
        validMessages.forEach(msg => {
            addMessage(
                msg.role, 
                msg.content, 
                msg.image || null, 
                msg.document_name || null,
                msg.document_url || null,
                msg.document_type || null,
                msg.document_text || null,
                null,
                msg.id || null,
                Boolean(msg.pinned),
                {
                    thought_content: msg.thought_content || null,
                    thought_duration_sec: msg.thought_duration_sec ?? null,
                    agent_steps: msg.agent_steps || [],
                    artifacts: msg.artifacts || [],
                    attachments: msg.attachments || [],
                    agent_action: msg.agent_action || null,
                    documents: msg.documents || [],
                    images: msg.images || [],
                    videos: msg.videos || [],
                    is_running: false
                }
            );
        });
    } else {
        chatMessages.innerHTML = '';
        if (typeof syncChatHeroVisibility === 'function') syncChatHeroVisibility(false);
    }
    
    if (typingIndicator && chatMessages) {
        chatMessages.appendChild(typingIndicator);
    }
    
    renderPinnedDrawer();
    updateQuickFilesBadge();
    const drawer = document.getElementById('chat-files-drawer');
    if (drawer && !drawer.classList.contains('hidden')) {
        renderChatFilesList();
    }
    isUserScrolledUp = false;
    if (scrollBottomBtn) {
        scrollBottomBtn.classList.add('hidden');
        scrollBottomBtn.classList.remove('is-streaming');
    }
    scrollToBottom(true, false);
}

async function loadChatHistory() {
    try {
        const response = await fetch('/api/history');
        const data = await response.json();
        
        if (typeof data.enable_training_logging === 'boolean') {
            updateTrainingBannerUI(data.enable_training_logging);
        }
        if (typeof data.roleplay_enabled === 'boolean') {
            updateRoleplayModeUI(data.roleplay_enabled);
        }
        if (typeof data.notifications_enabled === 'boolean') {
            updateNotificationsModeUI(data.notifications_enabled);
        }

        renderMessagesList(data.history || []);
        updateMemoryCount();
    } catch (error) {
        console.error('Error loading history:', error);
    }
}

let currentSessionsData = [];

function highlightActiveSessionInList(targetId = activeSessionId) {
    if (sidebarSessionList) {
        sidebarSessionList.querySelectorAll('.session-item[data-session-id]').forEach((item) => {
            const isTarget = item.dataset.sessionId === targetId;
            item.classList.toggle('active', isTarget);
            if (isTarget) item.classList.remove('is-unread-done');
        });
    }
    document.querySelectorAll('#sidebar-projects-tree .ag-proj-conv-item[data-session-id], #sidebar-pinned-list .ag-pinned-item[data-session-id]').forEach((item) => {
        const isTarget = item.dataset.sessionId === targetId;
        item.classList.toggle('active', isTarget);
        if (isTarget) item.classList.remove('is-unread-done');
    });
    if (sessionSelect && targetId) {
        sessionSelect.value = targetId;
    }
}

function applySessionsListUI(sessions, runningSessions = [], activeIdOverride = null) {
    if (!Array.isArray(sessions)) return;
    currentSessionsData = sessions;
    const displayActiveId = activeIdOverride || activeSessionId || 'default';
    serverRunningSessions = new Set(
        (Array.isArray(runningSessions) ? runningSessions : []).filter(id => !isSessionRecentlyAborted(id))
    );
    sessions.forEach(s => {
        if (s && s.is_running && !isSessionRecentlyAborted(s.id)) serverRunningSessions.add(s.id);
    });

    const activeSession = sessions.find(s => s.id === displayActiveId);
    const isCurrentSessionPinned = activeSession ? Boolean(activeSession.pinned) : false;
    updateChatMenuPinState(isCurrentSessionPinned);

    if (activeSession && activeSession.title && activeSession.title !== 'New chat' && activeSession.title !== 'Chat baru' && activeSession.title !== 'New Conversation') {
        document.title = `${activeSession.title} · ShiroHaru`;
    } else {
        document.title = 'ShiroHaru';
    }

    if (sessionSelect) {
        sessionSelect.innerHTML = '';
        sessions.forEach(s => {
            const opt = document.createElement('option');
            opt.value = s.id;
            const baseLabel = (s.pinned ? '📌 ' : '') + (s.title || `Chat ${s.id.slice(0, 6)}`);
            const running = isSessionRunning(s.id);
            const hasUnread = !running && unreadDoneSessions.has(s.id) && s.id !== displayActiveId;
            opt.textContent = running ? `⏳ ${baseLabel}` : (hasUnread ? `✓ ${baseLabel}` : baseLabel);
            if (s.id === displayActiveId) {
                opt.selected = true;
            }
            sessionSelect.appendChild(opt);
        });
    }

    if (sidebarSessionList) {
        sidebarSessionList.innerHTML = '';
        if (sessions.length === 0) {
            const emptyTip = document.createElement('div');
            emptyTip.className = 'session-empty';
            emptyTip.textContent = t('no_sessions');
            sidebarSessionList.appendChild(emptyTip);
        } else {
            sessions.forEach(s => {
                const running = isSessionRunning(s.id);
                const hasUnread = !running && unreadDoneSessions.has(s.id) && s.id !== displayActiveId;
                const item = document.createElement('div');
                item.className = 'session-item'
                    + (s.id === displayActiveId ? ' active' : '')
                    + (s.pinned ? ' is-pinned' : '')
                    + (running ? ' is-running' : '')
                    + (hasUnread ? ' is-unread-done' : '');
                item.dataset.sessionId = s.id;

                const content = document.createElement('div');
                content.className = 'session-item-content';

                const icon = document.createElement('i');
                icon.className = 'ph ph-chat-teardrop-text session-item-icon';

                const titleSpan = document.createElement('span');
                titleSpan.className = 'session-item-title';
                const sessionFullTitle = s.title || `Chat ${s.id.slice(0, 6)}`;
                titleSpan.textContent = sessionFullTitle;
                item.title = sessionFullTitle;
                titleSpan.title = sessionFullTitle;

                content.appendChild(icon);
                content.appendChild(titleSpan);

                if (running) {
                    const runBadge = document.createElement('span');
                    runBadge.className = 'session-running-badge';
                    runBadge.title = t('session_running_label');
                    runBadge.innerHTML = '<span class="ag-spinner-ring" aria-hidden="true"></span>';
                    content.appendChild(runBadge);
                } else if (hasUnread) {
                    const doneDot = document.createElement('span');
                    doneDot.className = 'session-done-dot';
                    doneDot.title = t('session_done_title');
                    content.appendChild(doneDot);
                }

                if (s.pinned) {
                    const pinBadge = document.createElement('span');
                    pinBadge.className = 'session-pin-badge';
                    pinBadge.title = t('pinned_badge');
                    pinBadge.innerHTML = '<i class="ph-fill ph-push-pin"></i>';
                    content.appendChild(pinBadge);
                }

                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'session-item-delete';
                delBtn.title = t('delete_chat_tooltip');
                delBtn.innerHTML = '<i class="ph ph-trash"></i>';
                delBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    deleteSessionById(s.id, s.title);
                });

                item.appendChild(content);
                item.appendChild(delBtn);

                item.addEventListener('click', () => {
                    switchSession(s.id);
                    if (window.innerWidth <= 768) {
                        closeSidebar();
                    }
                });

                sidebarSessionList.appendChild(item);
            });
        }
    }
    if (typeof loadProjectsTreeSessions === 'function') {
        loadProjectsTreeSessions();
    }
}

async function loadSessions(options = {}) {
    const { syncActive = false, renderMessages = false } = options || {};
    const seqAtStart = sessionSwitchSeq;
    try {
        const res = await fetch('/api/sessions');
        const data = await res.json();
        if (seqAtStart !== sessionSwitchSeq) return;
        if (data.sessions) {
            if (syncActive && data.active_session_id) {
                activeSessionId = data.active_session_id;
            }
            const displayId = activeSessionId || data.active_session_id || 'default';
            if (renderMessages && data.active_session_id === displayId && Array.isArray(data.messages) && !isActiveSessionGenerating()) {
                const existingMsgs = chatMessages ? chatMessages.querySelectorAll('.message:not(#typing-indicator)') : [];
                const isOnlyGreeting = existingMsgs.length === 1 && existingMsgs[0].querySelector('[data-i18n="welcome_greeting"]');
                if (existingMsgs.length === 0 || isOnlyGreeting) {
                    renderMessagesList(data.messages);
                }
            }
            applySessionsListUI(data.sessions, data.running_sessions || [], displayId);
        }
    } catch (e) {
        console.error("Error loading sessions:", e);
    }
}

function isDefaultDraftTitle(title) {
    const norm = String(title || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return !norm || norm === 'new conversation' || norm === 'new chat' || norm === 'chat baru' || norm === 'obrolan baru' || norm === 'untitled conversation';
}

const STANDALONE_PROJECT_ID = '__standalone__';

async function createNewSession(projectIdOverride = null) {
    const targetProjectId = projectIdOverride || (cachedProjectsTreeData?.active_is_standalone ? STANDALONE_PROJECT_ID : null);
    const activeMeta = (currentSessionsData || []).find(s => s.id === activeSessionId);
    const sameBucket = !targetProjectId || (activeMeta && activeMeta.project_id === targetProjectId);
    const hasVisibleMsgs = chatMessages ? chatMessages.querySelectorAll('.message:not(#typing-indicator)').length > 0 : false;
    if (sameBucket && !hasVisibleMsgs && !isSessionRunning(activeSessionId) && (!activeMeta || (isDefaultDraftTitle(activeMeta.title) && (activeMeta.message_count || 0) === 0))) {
        if (typeof syncChatHeroVisibility === 'function') syncChatHeroVisibility(false);
        if (typeof window.startHeroWaveIfVisible === 'function') window.startHeroWaveIfVisible();
        if (userInput) userInput.focus();
        if (window.innerWidth <= 768 && typeof closeSidebar === 'function') closeSidebar();
        return;
    }

    const seq = ++sessionSwitchSeq;
    detachAllRunDOMRefs();
    showTyping(false);
    if (chatMessages) chatMessages.classList.add('is-switching');
    try {
        if (status) status.textContent = '...';
        const res = await fetch('/api/sessions/new', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: t('new_chat'), project_id: targetProjectId || undefined })
        });
        const data = await res.json();
        if (seq !== sessionSwitchSeq) return;
        if (data.success) {
            activeSessionId = data.session_id;
            unreadDoneSessions.delete(activeSessionId);
            try {
                window.history.pushState(null, '', '/chat/' + data.session_id);
            } catch (e) {}

            clearAttachedDocument();
            clearAttachedImage();
            clearAttachedVideo();

            chatMessages.innerHTML = '';
            if (typingIndicator && chatMessages) {
                chatMessages.appendChild(typingIndicator);
            }
            if (typeof syncChatHeroVisibility === 'function') syncChatHeroVisibility(false);
            if (typeof window.startHeroWaveIfVisible === 'function') window.startHeroWaveIfVisible();
            if (typeof loadProviderSettings === 'function') loadProviderSettings();
            renderPinnedDrawer();
            updateQuickFilesBadge();
            const drawer = document.getElementById('chat-files-drawer');
            if (drawer && !drawer.classList.contains('hidden')) {
                renderChatFilesList();
            }
            if (data.tree) {
                cachedProjectsTreeData = data.tree;
            }
            if (Array.isArray(data.sessions)) {
                applySessionsListUI(data.sessions, data.running_sessions || [], activeSessionId);
            } else {
                await loadSessions({ syncActive: false, renderMessages: false });
            }
            syncActiveSessionUI();
            updateMemoryCount();
            if (typeof refreshChangedFilesBar === 'function') refreshChangedFilesBar(activeSessionId);
            if (typeof refreshBrainState === 'function') refreshBrainState(activeSessionId);
            if (userInput) userInput.focus();
        }
    } catch (e) {
        console.error("Error creating new session:", e);
        if (status) status.textContent = 'Error';
    } finally {
        if (chatMessages && seq === sessionSwitchSeq) chatMessages.classList.remove('is-switching');
    }
}

async function switchSession(sessionId, force = false) {
    if (!sessionId || (sessionId === activeSessionId && !force)) return;
    const prevSessionId = activeSessionId;
    const seq = ++sessionSwitchSeq;
    activeSessionId = sessionId;
    detachAllRunDOMRefs();
    showTyping(false);
    unreadDoneSessions.delete(sessionId);
    dismissSessionDoneNotifications(sessionId);
    highlightActiveSessionInList(sessionId);
    if (chatMessages) chatMessages.classList.add('is-switching');
    try {
        if (status) status.textContent = '...';
        const res = await fetch('/api/sessions/switch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: sessionId })
        });
        const data = await res.json();
        if (seq !== sessionSwitchSeq) return;
        if (data.success) {
            try {
                if (window.location.pathname !== '/chat/' + sessionId) {
                    window.history.pushState(null, '', '/chat/' + sessionId);
                }
            } catch (e) {}

            clearAttachedDocument();
            clearAttachedImage();
            clearAttachedVideo();

            renderMessagesList(data.messages || []);
            if (Array.isArray(data.sessions)) {
                applySessionsListUI(data.sessions, data.running_sessions || [], sessionId);
            } else {
                await loadSessions({ syncActive: false, renderMessages: false });
            }
            syncActiveSessionUI();
            updateMemoryCount();
            if (typeof refreshChangedFilesBar === 'function') refreshChangedFilesBar(activeSessionId);
            if (typeof refreshBrainState === 'function') refreshBrainState(activeSessionId);
            if (userInput) userInput.focus();
        } else {
            activeSessionId = prevSessionId;
            highlightActiveSessionInList(prevSessionId);
            syncActiveSessionUI();
        }
    } catch (e) {
        console.error("Error switching session:", e);
        if (seq === sessionSwitchSeq) {
            activeSessionId = prevSessionId;
            highlightActiveSessionInList(prevSessionId);
            if (status) status.textContent = 'Error';
        }
    } finally {
        if (chatMessages && seq === sessionSwitchSeq) chatMessages.classList.remove('is-switching');
    }
}

async function deleteSessionById(sessionId, title, projectId = null) {
    const sessionName = title || (currentLang === 'en' ? 'this conversation' : 'percakapan ini');
    const isEnglish = currentLang === 'en';

    const dialogTitle = isEnglish ? 'Delete conversation?' : 'Hapus percakapan?';
    const dialogSubtitle = `"${sessionName}"`;
    const dialogMessage = isEnglish
        ? 'Are you sure you want to delete this conversation session?'
        : 'Apakah Anda yakin ingin menghapus sesi percakapan ini?';

    const dialogNotes = isEnglish ? [
        enableTrainingLogging
            ? 'Visible messages in this session will be removed.'
            : 'Private Session Mode is active (Training Logging OFF).',
        enableTrainingLogging
            ? 'Training dataset & previously learned memories remain safely preserved.'
            : 'This session will be permanently erased without saving to training data.'
    ] : [
        enableTrainingLogging
            ? 'Percakapan di sesi ini akan dihapus.'
            : 'Mode Sesi Privat aktif (Simpan Data Training: OFF).',
        enableTrainingLogging
            ? 'Seluruh data pelatihan (training dataset) dan fakta ingatan Shiro tetap tersimpan aman.'
            : 'Percakapan sesi ini akan dihapus permanen tanpa direkam ke dataset training.'
    ];

    const confirmed = await showConfirmDialog({
        title: dialogTitle,
        subtitle: dialogSubtitle,
        message: dialogMessage,
        notes: dialogNotes,
        confirmText: isEnglish ? 'Delete' : 'Hapus',
        cancelText: isEnglish ? 'Cancel' : 'Batal',
        isDanger: true,
        icon: 'ph-trash'
    });

    if (!confirmed) return;

    const deletingActive = (sessionId === activeSessionId);
    const seq = deletingActive ? ++sessionSwitchSeq : sessionSwitchSeq;
    const runningTarget = sessionRuns.get(sessionId);
    if (runningTarget && runningTarget.isRunning && runningTarget.abortController) {
        runningTarget.aborted = true;
        runningTarget.abortController.abort();
    }
    sessionQueues.delete(sessionId);
    unreadDoneSessions.delete(sessionId);
    dismissSessionDoneNotifications(sessionId);

    try {
        if (deletingActive && status) status.textContent = '...';
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
            method: 'DELETE'
        });
        const data = await res.json();
        if (deletingActive && seq !== sessionSwitchSeq) return;
        if (data.success) {
            if (data.tree) {
                cachedProjectsTreeData = data.tree;
                if (typeof renderProjectsTreeSessions === 'function') renderProjectsTreeSessions();
            } else if (typeof loadProjectsTreeSessions === 'function') {
                loadProjectsTreeSessions();
            }

            if (deletingActive) {
                activeSessionId = data.active_session_id;
                detachAllRunDOMRefs();
                clearAttachedDocument();
                clearAttachedImage();
                clearAttachedVideo();

                renderMessagesList(data.messages || []);
                const runIds = Array.isArray(data.running_sessions) ? data.running_sessions : Array.from(sessionRuns.keys());
                if (Array.isArray(data.sessions)) {
                    applySessionsListUI(data.sessions, runIds, activeSessionId);
                } else {
                    await loadSessions({ syncActive: false, renderMessages: false });
                }
                syncActiveSessionUI();
                updateMemoryCount();
                if (typeof refreshChangedFilesBar === 'function') refreshChangedFilesBar(activeSessionId);
                if (typeof refreshBrainState === 'function') refreshBrainState(activeSessionId);
            } else {
                if (Array.isArray(data.sessions) && (!projectId || projectId === data.active_project_id)) {
                    const runIds = Array.isArray(data.running_sessions) ? data.running_sessions : Array.from(sessionRuns.keys());
                    applySessionsListUI(data.sessions, runIds, activeSessionId);
                }
                updateSidebarRunningIndicators();
            }
        } else if (deletingActive && status) {
            status.textContent = 'Error';
        }
    } catch (e) {
        console.error("Error deleting session:", e);
        if (deletingActive && status) status.textContent = 'Error';
    }
}

async function deleteCurrentSession() {
    deleteSessionById(activeSessionId);
}

// --- Gemini-Style 3-Dots Dropdown Actions & Session Management ---
function updateChatMenuPinState(isPinned) {
    const pinIcon = document.getElementById('action-pin-icon');
    const pinLabel = document.getElementById('action-pin-label');
    const pinItem = document.getElementById('action-pin-chat');
    if (pinIcon) {
        pinIcon.className = isPinned ? 'ph-fill ph-push-pin' : 'ph ph-push-pin';
    }
    if (pinLabel) {
        pinLabel.setAttribute('data-i18n', isPinned ? 'menu_unpin_chat' : 'menu_pin_chat');
        pinLabel.textContent = t(isPinned ? 'menu_unpin_chat' : 'menu_pin_chat');
    }
    if (pinItem) {
        pinItem.classList.toggle('item-active', Boolean(isPinned));
    }
}

function toggleChatActionsMenu(forceState) {
    const menu = document.getElementById('chat-actions-menu');
    const btn = document.getElementById('chat-actions-btn');
    if (!menu) return;
    const shouldOpen = forceState !== undefined ? Boolean(forceState) : menu.classList.contains('hidden');
    if (shouldOpen) {
        menu.classList.remove('hidden');
        if (btn) {
            btn.classList.add('active');
            btn.setAttribute('aria-expanded', 'true');
        }
    } else {
        menu.classList.add('hidden');
        if (btn) {
            btn.classList.remove('active');
            btn.setAttribute('aria-expanded', 'false');
        }
    }
}

document.addEventListener('click', (e) => {
    const menu = document.getElementById('chat-actions-menu');
    const btn = document.getElementById('chat-actions-btn');
    if (menu && !menu.classList.contains('hidden')) {
        if (!e.target.closest('#chat-actions-menu') && !e.target.closest('#chat-actions-btn')) {
            toggleChatActionsMenu(false);
        }
    }
});

async function togglePinActiveSession() {
    toggleChatActionsMenu(false);
    try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(activeSessionId)}/pin`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        const data = await res.json();
        if (data.success) {
            updateChatMenuPinState(data.pinned);
            if (data.tree) {
                cachedProjectsTreeData = data.tree;
                if (typeof renderProjectsTreeSessions === 'function') renderProjectsTreeSessions();
            }
            await loadSessions();
            showToast(data.pinned ? t('session_pinned_toast') : t('session_unpinned_toast'));
        } else {
            showToast(data.error || 'Gagal mengubah status sematan');
        }
    } catch (e) {
        console.error("Error pinning session:", e);
        showToast('Error koneksi saat menyematkan obrolan');
    }
}

// Rename Session Modal Handlers
function openRenameModal() {
    toggleChatActionsMenu(false);
    const modal = document.getElementById('rename-modal');
    const input = document.getElementById('rename-input');
    if (!modal || !input) return;

    const currentSession = currentSessionsData.find(s => s.id === activeSessionId);
    input.value = currentSession ? (currentSession.title || '') : '';
    modal.classList.remove('hidden');
    setTimeout(() => {
        input.focus();
        input.select();
    }, 50);
}

function closeRenameModal() {
    const modal = document.getElementById('rename-modal');
    if (modal) modal.classList.add('hidden');
}

function handleRenameBackdropClick(e) {
    const modal = document.getElementById('rename-modal');
    if (e.target === modal) {
        closeRenameModal();
    }
}

async function saveRenameSession() {
    const input = document.getElementById('rename-input');
    if (!input) return;
    const newTitle = input.value.trim();
    if (!newTitle) {
        showToast(currentLang === 'en' ? 'Conversation title cannot be empty' : 'Judul percakapan tidak boleh kosong');
        input.focus();
        return;
    }

    try {
        const res = await fetch(`/api/sessions/${activeSessionId}/rename`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: newTitle })
        });
        const data = await res.json();
        if (data.success) {
            closeRenameModal();
            await loadSessions();
            showToast(t('session_renamed_toast'));
        } else {
            showToast(data.error || 'Gagal mengubah nama percakapan');
        }
    } catch (e) {
        console.error("Error renaming session:", e);
        showToast('Error koneksi saat mengubah nama obrolan');
    }
}

// ==========================================================================
// Claude-Style Share Conversation Link
// ==========================================================================
function openShareModal() {
    const shareModal = document.getElementById('share-modal');
    if (!shareModal) return;
    const shareUrl = `${window.location.origin}/chat/${activeSessionId}`;
    const input = document.getElementById('share-link-input');
    if (input) input.value = shareUrl;
    
    const currentSession = currentSessionsData.find(s => s.id === activeSessionId);
    const sessionTitle = currentSession ? (currentSession.title || 'Obrolan') : 'Obrolan';
    const titleEl = document.getElementById('share-session-title');
    if (titleEl) titleEl.textContent = sessionTitle;
    const metaEl = document.getElementById('share-session-meta');
    if (metaEl) metaEl.textContent = `ID: ${activeSessionId}`;

    shareModal.classList.remove('hidden');
    if (input) {
        input.focus();
        input.select();
    }
}

function closeShareModal() {
    const shareModal = document.getElementById('share-modal');
    if (shareModal) shareModal.classList.add('hidden');
}

function handleShareBackdropClick(e) {
    if (e.target && e.target.id === 'share-modal') {
        closeShareModal();
    }
}

async function copyShareLink() {
    const shareUrl = `${window.location.origin}/chat/${activeSessionId}`;
    try {
        await navigator.clipboard.writeText(shareUrl);
    } catch (e) {
        const input = document.getElementById('share-link-input');
        if (input) {
            input.select();
            document.execCommand('copy');
        }
    }
    const copyText = document.getElementById('share-copy-text');
    const copyIcon = document.getElementById('share-copy-icon');
    if (copyText) copyText.textContent = t('copied') || 'Tersalin!';
    if (copyIcon) copyIcon.className = 'ph ph-check';
    showToast(t('link_copied_toast'));
    setTimeout(() => {
        if (copyText) copyText.textContent = t('copy_link_btn') || 'Salin';
        if (copyIcon) copyIcon.className = 'ph ph-copy';
    }, 2000);
}

// Share Conversation (Generate and copy unique Claude-style URL, then open dialog)
async function shareCurrentChat() {
    toggleChatActionsMenu(false);
    const shareUrl = `${window.location.origin}/chat/${activeSessionId}`;
    try {
        await navigator.clipboard.writeText(shareUrl);
        showToast(t('link_copied_toast'));
    } catch (e) {
        console.warn('Clipboard write error:', e);
    }
    openShareModal();
}

// Export Conversation (.md file download)
function exportCurrentChat() {
    toggleChatActionsMenu(false);
    const msgEls = document.querySelectorAll('#chat-messages .message:not(.typing-indicator)');
    if (!msgEls || msgEls.length === 0) {
        showToast(t('no_sessions'));
        return;
    }

    const currentSession = currentSessionsData.find(s => s.id === activeSessionId);
    const sessionTitle = currentSession ? (currentSession.title || 'chat') : 'chat';
    const safeTitle = sessionTitle.replace(/[^\w\s-]/gi, '').trim().replace(/\s+/g, '_') || 'shiro_chat';

    const lines = [];
    lines.push(`# ${sessionTitle}`);
    lines.push(`Sesi: ${activeSessionId} | Waktu Ekspor: ${new Date().toISOString()}\n`);

    msgEls.forEach(el => {
        const isUser = el.classList.contains('user');
        const role = isUser ? 'User' : 'Assistant (Shiro)';
        const bubble = el.querySelector('.bubble');
        if (bubble && !bubble.classList.contains('typing-bubble') && !el.classList.contains('typing-indicator')) {
            const text = bubble.innerText.trim();
            if (text && text !== '...' && !text.startsWith('Sedang memproses')) {
                lines.push(`**${role}:**\n${text}\n`);
            }
        }
    });

    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeTitle}_${Date.now()}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(t('export_started_toast'));
}

// ==========================================================================
// ChatGPT-Style "Files in Chat" Drawer Panel
// ==========================================================================
function openChatFilesDrawer() {
    const drawer = document.getElementById('chat-files-drawer');
    if (!drawer) return;
    renderChatFilesList();
    drawer.classList.remove('hidden');
}

function closeChatFilesDrawer() {
    const drawer = document.getElementById('chat-files-drawer');
    if (drawer) drawer.classList.add('hidden');
}

function toggleChatFilesDrawer() {
    const drawer = document.getElementById('chat-files-drawer');
    if (!drawer) return;
    if (drawer.classList.contains('hidden')) {
        openChatFilesDrawer();
    } else {
        closeChatFilesDrawer();
    }
}

function triggerDocUploadFromDrawer() {
    const input = document.getElementById('doc-file-input');
    if (input) input.click();
}

function showChatFiles() {
    toggleChatActionsMenu(false);
    openChatFilesDrawer();
}

function collectSessionDownloadableFiles() {
    const files = [];
    const seen = new Set();

    // 1. Artifact & blok kode dari AI (terbaru di atas agar langsung terlihat tanpa scroll)
    const assistantMsgs = Array.from(document.querySelectorAll('#chat-messages .message.assistant')).reverse();
    assistantMsgs.forEach((el) => {
        el.querySelectorAll('.ag-artifact-card').forEach((card) => {
            const dlLink = card.querySelector('.ag-artifact-dl-btn');
            const nameEl = card.querySelector('.ag-artifact-name');
            const subEl = card.querySelector('.ag-artifact-sub');
            const fname = (nameEl && nameEl.textContent ? nameEl.textContent.trim() : '') || (dlLink ? dlLink.getAttribute('download') : '');
            const url = dlLink ? dlLink.getAttribute('href') : '';
            if (!fname || !url) return;
            const key = `art_${fname}_${url}`;
            if (!seen.has(key)) {
                seen.add(key);
                files.push({
                    type: 'artifact',
                    filename: fname,
                    url: url,
                    metaText: subEl ? subEl.textContent.trim() : '',
                    sourceLabel: t('ai_generated_tag'),
                    targetEl: card,
                });
            }
        });

        const wrappers = Array.from(el.querySelectorAll('.code-block-wrapper'))
            .filter(wr => wr.dataset.downloadable !== 'false')
            .reverse();
        wrappers.forEach((wr, idx) => {
            const meta = resolveCodeBlockMeta(wr);
            if (!meta) return;
            const key = `code_${meta.filename}_${meta.text.length}_${idx}`;
            files.push({
                type: 'ai_code',
                filename: meta.filename,
                fileType: meta.ext || meta.lang || 'txt',
                sourceLabel: t('ai_generated_tag'),
                wrapperEl: wr,
            });
        });
    });

    // 2. Lampiran aktif di composer
    if (attachedDocument && attachedDocument.filename) {
        const key = 'doc_' + attachedDocument.filename;
        if (!seen.has(key)) {
            seen.add(key);
            files.push({
                type: 'doc',
                filename: attachedDocument.filename,
                url: attachedDocument.url || '',
                fileType: attachedDocument.file_type || 'dokumen',
                textContent: attachedDocument.text_content || '',
                activeAttached: true
            });
        }
    }
    if (attachedImage && attachedImage.filename) {
        const key = 'img_' + attachedImage.filename;
        if (!seen.has(key)) {
            seen.add(key);
            files.push({
                type: 'image',
                filename: attachedImage.filename,
                url: attachedImage.url || attachedImage.data_url || '',
                activeAttached: true
            });
        }
    }

    // 3. Dokumen & gambar unggahan pada riwayat chat
    const msgEls = document.querySelectorAll('#chat-messages .message');
    msgEls.forEach(el => {
        el.querySelectorAll('.chat-doc-card').forEach(card => {
            const nameEl = card.querySelector('.chat-doc-name');
            const fname = nameEl ? nameEl.textContent.trim() : '';
            const key = 'doc_' + fname;
            if (fname && !seen.has(key)) {
                seen.add(key);
                files.push({
                    type: 'doc',
                    filename: fname,
                    url: `/api/files/${encodeURIComponent(fname)}`,
                    fileType: fname.split('.').pop() || ''
                });
            }
        });
        const imgEl = el.querySelector('.chat-img-attachment');
        if (imgEl) {
            const src = imgEl.getAttribute('src');
            const fname = imgEl.getAttribute('alt') || 'gambar.png';
            const key = 'img_' + (src || fname);
            if (src && !seen.has(key)) {
                seen.add(key);
                files.push({
                    type: 'image',
                    filename: fname,
                    url: src
                });
            }
        }
    });

    return files;
}

function updateQuickFilesBadge() {
    const btn = document.getElementById('quick-files-btn');
    const cntEl = document.getElementById('quick-files-count');
    if (!btn || !cntEl) return;
    const aiCount = document.querySelectorAll('#chat-messages .message.assistant .code-block-wrapper[data-downloadable="true"], #chat-messages .message.assistant .ag-artifact-card').length;
    const totalCount = aiCount || collectSessionDownloadableFiles().length;
    if (totalCount > 0) {
        cntEl.textContent = String(totalCount);
        btn.classList.remove('hidden');
    } else {
        cntEl.textContent = '0';
        btn.classList.add('hidden');
    }
    const drawer = document.getElementById('chat-files-drawer');
    if (drawer && !drawer.classList.contains('hidden')) {
        renderChatFilesList();
    }
}

function renderChatFilesList() {
    const listContainer = document.getElementById('chat-files-list');
    const emptyState = document.getElementById('chat-files-empty');
    if (!listContainer) return;
    listContainer.innerHTML = '';

    const files = collectSessionDownloadableFiles();

    if (files.length === 0) {
        if (emptyState) emptyState.classList.remove('hidden');
        return;
    }

    if (emptyState) emptyState.classList.add('hidden');

    files.forEach(f => {
        const item = document.createElement('div');
        item.className = 'chat-file-card';

        let iconHtml = '';
        const ext = (f.filename.split('.').pop() || '').toLowerCase();
        const isCodeExt = ['py', 'js', 'ts', 'jsx', 'tsx', 'cpp', 'c', 'cs', 'go', 'rs', 'php', 'html', 'css', 'json', 'yaml', 'yml', 'sql', 'sh', 'bat', 'ps1'].includes(ext);

        if (f.type === 'image') {
            if (f.url) {
                iconHtml = `<img src="${escapeHtml(f.url)}" class="chat-file-thumb-img" alt="${escapeHtml(f.filename)}" />`;
            } else {
                iconHtml = `<div class="chat-file-card-icon is-image"><i class="ph ph-image"></i></div>`;
            }
        } else if (f.type === 'artifact') {
            iconHtml = `<div class="chat-file-card-icon is-code"><i class="ph ph-file-zip"></i></div>`;
        } else if (isCodeExt || f.type === 'ai_code') {
            iconHtml = `<div class="chat-file-card-icon is-code"><i class="ph ph-file-code"></i></div>`;
        } else {
            iconHtml = `<div class="chat-file-card-icon is-doc"><i class="ph ph-file-text"></i></div>`;
        }

        const typeLabel = ext ? ext.toUpperCase() : (f.type === 'image' ? 'IMG' : 'DOC');

        if (f.type === 'ai_code' || f.type === 'artifact') {
            item.innerHTML = `
                ${iconHtml}
                <div class="chat-file-card-info">
                    <span class="chat-file-card-name" title="${escapeHtml(f.filename)}">${escapeHtml(f.filename)}</span>
                    <span class="chat-file-card-meta">
                        <span class="file-ext-tag">${escapeHtml(typeLabel)}</span>
                        • ${escapeHtml(f.sourceLabel || t('ai_generated_tag'))}${f.metaText ? ` · ${escapeHtml(f.metaText)}` : ''}
                    </span>
                </div>
                <div class="chat-file-card-actions">
                    <button type="button" class="btn-file-action download-btn" title="${escapeHtml(t('download_code'))} ${escapeHtml(f.filename)}" data-action="download">
                        <i class="ph ph-download-simple"></i>
                    </button>
                </div>
            `;
            const dlBtn = item.querySelector('.btn-file-action.download-btn');
            if (dlBtn) {
                dlBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (f.type === 'ai_code' && f.wrapperEl) {
                        downloadCodeFromWrapper(f.wrapperEl, dlBtn, false);
                    } else if (f.url) {
                        const a = document.createElement('a');
                        a.href = f.url;
                        a.download = f.filename;
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                    }
                });
            }
            item.addEventListener('click', () => {
                if (f.wrapperEl) {
                    f.wrapperEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                } else if (f.targetEl) {
                    f.targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            });
            listContainer.appendChild(item);
            return;
        }

        item.innerHTML = `
            ${iconHtml}
            <div class="chat-file-card-info">
                <span class="chat-file-card-name" title="${escapeHtml(f.filename)}">${escapeHtml(f.filename)}</span>
                <span class="chat-file-card-meta">
                    <span class="file-ext-tag">${escapeHtml(typeLabel)}</span>
                    ${f.activeAttached ? '• Terpasang di composer' : ''}
                </span>
            </div>
            <div class="chat-file-card-actions">
                <button type="button" class="btn-file-action attach-btn" title="${t('attach_to_chat')}" data-action="attach">
                    <i class="ph ph-paperclip"></i>
                </button>
                <button type="button" class="btn-file-action view-btn" title="${t('view_file')}" data-action="view">
                    <i class="ph ph-arrow-square-out"></i>
                </button>
            </div>
        `;

        // Click on "Attach"
        const attachBtn = item.querySelector('.btn-file-action.attach-btn');
        if (attachBtn) {
            attachBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (f.type === 'image') {
                    attachImageFromExisting(f.filename, f.url);
                } else {
                    attachDocumentFromExisting(f.filename, f.url, f.fileType, f.textContent);
                }
            });
        }

        // Click on "View" or item card
        const viewBtn = item.querySelector('.btn-file-action.view-btn');
        if (viewBtn) {
            viewBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                openFilePreview(f);
            });
        }

        item.addEventListener('click', () => {
            openFilePreview(f);
        });

        listContainer.appendChild(item);
    });
}

function openFilePreview(f) {
    if (f.type === 'image') {
        openImageLightbox(f.url, f.filename);
    } else {
        openDocModal(f.filename, f.url, f.fileType || '', f.textContent || '');
    }
}

function attachDocumentFromExisting(filename, url, fileType, textContent) {
    attachedDocument = {
        filename: filename,
        url: url,
        file_type: fileType || 'dokumen',
        text_content: textContent || ''
    };
    if (docPreviewName) docPreviewName.textContent = filename;
    if (docPreviewBar) docPreviewBar.classList.remove('hidden');
    if (userInput) userInput.focus();
    showToast(t('file_attached_toast'));
}

function attachImageFromExisting(filename, url) {
    attachedImage = {
        filename: filename,
        url: url,
        data_url: url
    };
    if (imagePreviewName) imagePreviewName.textContent = filename;
    if (imagePreviewThumb) imagePreviewThumb.src = url;
    if (imagePreviewBar) imagePreviewBar.classList.remove('hidden');
    if (userInput) userInput.focus();
    showToast(t('image_attached_toast'));
}

// Sidebar Controls
function isSidebarCollapsed() {
    if (!chatSidebar) return false;
    return chatSidebar.classList.contains('collapsed');
}

function openSidebar() {
    if (!chatSidebar) return;
    chatSidebar.classList.remove('collapsed');
    if (appLayout) {
        appLayout.classList.remove('sidebar-collapsed');
    }
    if (sidebarBackdrop) {
        sidebarBackdrop.classList.remove('hidden');
    }
    try {
        localStorage.setItem('shiro_sidebar_collapsed', 'false');
    } catch (e) {}
    if (typeof clampLayoutPanels === 'function') clampLayoutPanels();
}

function closeSidebar() {
    if (!chatSidebar) return;
    chatSidebar.classList.add('collapsed');
    if (appLayout) {
        appLayout.classList.add('sidebar-collapsed');
    }
    if (sidebarBackdrop) {
        sidebarBackdrop.classList.add('hidden');
    }
    try {
        localStorage.setItem('shiro_sidebar_collapsed', 'true');
    } catch (e) {}
    if (typeof clampLayoutPanels === 'function') clampLayoutPanels();
}

function toggleSidebar() {
    if (isSidebarCollapsed()) {
        openSidebar();
    } else {
        closeSidebar();
    }
}

function initSidebarState() {
    if (!chatSidebar) return;
    try {
        const saved = localStorage.getItem('shiro_sidebar_collapsed');
        if (saved === 'true') {
            closeSidebar();
        } else if (saved === 'false') {
            openSidebar();
        } else {
            if (window.innerWidth <= 768) {
                closeSidebar();
            } else {
                openSidebar();
            }
        }
    } catch (e) {
        if (window.innerWidth <= 768) {
            closeSidebar();
        }
    }
}

function initSidebarResizer() {
    const resizer = document.getElementById('sidebar-resizer');
    const sidebar = document.getElementById('chat-sidebar');
    if (!resizer || !sidebar) return;

    try {
        const savedWidth = localStorage.getItem('shiro_sidebar_width');
        if (savedWidth) {
            const w = parseInt(savedWidth, 10);
            const clampedW = Math.min(Math.max(w, 220), 360);
            if (!Number.isNaN(w) && w >= 220) {
                document.documentElement.style.setProperty('--sidebar-width', `${clampedW}px`);
                sidebar.style.width = `${clampedW}px`;
            }
        }
    } catch (e) {}

    let isDragging = false;
    let startX = 0;
    let startWidth = 260;

    const onMouseDown = (e) => {
        if (window.innerWidth <= 768 || sidebar.classList.contains('collapsed')) return;
        isDragging = true;
        startX = e.clientX;
        startWidth = sidebar.getBoundingClientRect().width;
        resizer.classList.add('is-dragging');
        resizer.classList.remove('at-limit');
        document.body.classList.add('sidebar-resizing');
        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
        e.preventDefault();
    };

    const onMouseMove = (e) => {
        if (!isDragging) return;
        const deltaX = e.clientX - startX;
        const maxW = typeof getMaxSidebarWidth === 'function' ? getMaxSidebarWidth() : 360;
        const rawNext = startWidth + deltaX;
        const newWidth = Math.min(Math.max(rawNext, 220), maxW);
        resizer.classList.toggle('at-limit', rawNext <= 220 || rawNext >= maxW);
        document.documentElement.style.setProperty('--sidebar-width', `${newWidth}px`);
        sidebar.style.width = `${newWidth}px`;
    };

    const onMouseUp = () => {
        if (!isDragging) return;
        isDragging = false;
        resizer.classList.remove('is-dragging', 'at-limit');
        document.body.classList.remove('sidebar-resizing');
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);

        try {
            const currentW = Math.round(sidebar.getBoundingClientRect().width);
            localStorage.setItem('shiro_sidebar_width', currentW);
        } catch (e) {}
    };

    resizer.addEventListener('mousedown', onMouseDown);

    // Double-click to reset width to default 260px
    resizer.addEventListener('dblclick', () => {
        document.documentElement.style.setProperty('--sidebar-width', '260px');
        sidebar.style.width = '260px';
        try {
            localStorage.removeItem('shiro_sidebar_width');
        } catch (e) {}
        showToast(currentLang === 'en' ? 'Sidebar width reset to 260px' : 'Lebar sidebar di-reset ke 260px');
    });

    // Touch dragging for hybrid laptops / tablets
    resizer.addEventListener('touchstart', (e) => {
        if (window.innerWidth <= 768 || sidebar.classList.contains('collapsed')) return;
        const touch = e.touches[0];
        isDragging = true;
        startX = touch.clientX;
        startWidth = sidebar.getBoundingClientRect().width;
        resizer.classList.add('is-dragging');
        document.body.classList.add('sidebar-resizing');
    }, { passive: true });

    window.addEventListener('touchmove', (e) => {
        if (!isDragging) return;
        const touch = e.touches[0];
        const deltaX = touch.clientX - startX;
        const newWidth = Math.min(Math.max(startWidth + deltaX, 220), 520);
        document.documentElement.style.setProperty('--sidebar-width', `${newWidth}px`);
        sidebar.style.width = `${newWidth}px`;
    }, { passive: true });

    window.addEventListener('touchend', () => {
        if (!isDragging) return;
        isDragging = false;
        resizer.classList.remove('is-dragging');
        document.body.classList.remove('sidebar-resizing');
        try {
            const currentW = Math.round(sidebar.getBoundingClientRect().width);
            localStorage.setItem('shiro_sidebar_width', currentW);
        } catch (e) {}
    });
}

function initModalTabsScroll() {
    const tabsContainer = document.getElementById('settings-modal-tabs') || document.querySelector('.modal-tabs');
    if (!tabsContainer) return;
    if (tabsContainer.scrollWidth <= tabsContainer.clientWidth + 2) return;

    let isDown = false;
    let startX = 0;
    let scrollLeft = 0;

    tabsContainer.addEventListener('mousedown', (e) => {
        isDown = true;
        tabsContainer.classList.add('is-dragging');
        startX = e.pageX - tabsContainer.offsetLeft;
        scrollLeft = tabsContainer.scrollLeft;
    });

    tabsContainer.addEventListener('mouseleave', () => {
        isDown = false;
        tabsContainer.classList.remove('is-dragging');
    });

    tabsContainer.addEventListener('mouseup', () => {
        isDown = false;
        tabsContainer.classList.remove('is-dragging');
    });

    tabsContainer.addEventListener('mousemove', (e) => {
        if (!isDown) return;
        e.preventDefault();
        const x = e.pageX - tabsContainer.offsetLeft;
        const walk = (x - startX) * 1.5;
        tabsContainer.scrollLeft = scrollLeft - walk;
    });

    tabsContainer.addEventListener('wheel', (e) => {
        if (e.deltaY !== 0) {
            e.preventDefault();
            tabsContainer.scrollLeft += e.deltaY;
        }
    }, { passive: false });
}

// Event Listeners
sendBtn.addEventListener('click', () => sendMessage());
stopBtn.addEventListener('click', () => stopGeneration());
if (newChatBtn) newChatBtn.addEventListener('click', () => createNewSession());
if (sidebarNewChatBtn) {
    sidebarNewChatBtn.addEventListener('click', () => {
        createNewSession(STANDALONE_PROJECT_ID);
        if (window.innerWidth <= 768) closeSidebar();
    });
}
if (openSidebarBtn) openSidebarBtn.addEventListener('click', toggleSidebar);
if (closeSidebarBtn) closeSidebarBtn.addEventListener('click', closeSidebar);
if (sidebarBackdrop) sidebarBackdrop.addEventListener('click', closeSidebar);

if (sidebarPipelineBtn) {
    sidebarPipelineBtn.addEventListener('click', () => {
        if (typeof openPipelineModal === 'function') openPipelineModal();
        if (window.innerWidth <= 768) closeSidebar();
    });
}
if (sidebarSettingsBtn) {
    sidebarSettingsBtn.addEventListener('click', () => {
        if (typeof openSettings === 'function') openSettings();
        if (window.innerWidth <= 768) closeSidebar();
    });
}

if (sessionSelect) sessionSelect.addEventListener('change', (e) => switchSession(e.target.value));
if (deleteChatBtn) deleteChatBtn.addEventListener('click', deleteCurrentSession);

// Gemini 3-Dots Menu & Rename Modal Listeners
const chatActionsBtn = document.getElementById('chat-actions-btn');
if (chatActionsBtn) {
    chatActionsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleChatActionsMenu();
    });
}

const actionShareChat = document.getElementById('action-share-chat');
if (actionShareChat) actionShareChat.addEventListener('click', shareCurrentChat);

const actionFilesChat = document.getElementById('action-files-chat');
if (actionFilesChat) actionFilesChat.addEventListener('click', showChatFiles);

const actionPinChat = document.getElementById('action-pin-chat');
if (actionPinChat) actionPinChat.addEventListener('click', togglePinActiveSession);

const actionRenameChat = document.getElementById('action-rename-chat');
if (actionRenameChat) actionRenameChat.addEventListener('click', openRenameModal);

const actionPinnedMsgs = document.getElementById('action-pinned-msgs');
if (actionPinnedMsgs) {
    actionPinnedMsgs.addEventListener('click', () => {
        toggleChatActionsMenu(false);
        togglePinnedDrawer();
    });
}

const actionExportChat = document.getElementById('action-export-chat');
if (actionExportChat) actionExportChat.addEventListener('click', exportCurrentChat);

const actionSettingsChat = document.getElementById('action-settings-chat');
if (actionSettingsChat) {
    actionSettingsChat.addEventListener('click', () => {
        toggleChatActionsMenu(false);
        openSettings();
    });
}

const actionLangToggle = document.getElementById('action-lang-toggle');
if (actionLangToggle) {
    actionLangToggle.addEventListener('click', () => {
        toggleChatActionsMenu(false);
        toggleQuickLanguage();
    });
}

const actionPipelineChat = document.getElementById('action-pipeline-chat');
if (actionPipelineChat) {
    actionPipelineChat.addEventListener('click', () => {
        toggleChatActionsMenu(false);
        openPipelineModal();
    });
}

const actionDeleteChat = document.getElementById('action-delete-chat');
if (actionDeleteChat) {
    actionDeleteChat.addEventListener('click', () => {
        toggleChatActionsMenu(false);
        deleteCurrentSession();
    });
}

const closeRenameModalBtn = document.getElementById('close-rename-modal');
if (closeRenameModalBtn) closeRenameModalBtn.addEventListener('click', closeRenameModal);

const btnCancelRename = document.getElementById('btn-cancel-rename');
if (btnCancelRename) btnCancelRename.addEventListener('click', closeRenameModal);

const btnSaveRename = document.getElementById('btn-save-rename');
if (btnSaveRename) btnSaveRename.addEventListener('click', saveRenameSession);

const renameInput = document.getElementById('rename-input');
if (renameInput) {
    renameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveRenameSession();
        } else if (e.key === 'Escape') {
            closeRenameModal();
        }
    });
}

function adjustInputHeight() {
    if (!userInput) return;
    userInput.style.height = 'auto';
    const scrollH = userInput.scrollHeight;
    const targetH = Math.min(Math.max(scrollH, 24), 140);
    userInput.style.height = targetH + 'px';
}

userInput.addEventListener('keydown', (e) => {
    if (typeof handleComposerAutocompleteKeydown === 'function' && handleComposerAutocompleteKeydown(e)) {
        return;
    }
    const useCtrlEnter = (typeof sendKeyBehavior !== 'undefined' && sendKeyBehavior === 'ctrl_enter');
    if (e.key === 'Enter') {
        if (useCtrlEnter) {
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                sendMessage();
            } else {
                setTimeout(adjustInputHeight, 0);
            }
            return;
        }
        if (e.shiftKey) {
            setTimeout(adjustInputHeight, 0);
            return;
        }
        e.preventDefault();
        sendMessage();
    }
});

userInput.addEventListener('input', () => {
    adjustInputHeight();
    updateComposerSendButton();
    if (typeof checkComposerAutocompleteTrigger === 'function') {
        checkComposerAutocompleteTrigger();
    }
    clearTimeout(triggerTimer);
    startTriggerTimer();
});

resetBtn.addEventListener('click', resetMemory);

function decodeHtmlEntities(text) {
    const textarea = document.createElement('textarea');
    textarea.innerHTML = text;
    return textarea.value;
}

// Settings Modal Functions
const settingsModal = document.getElementById('settings-modal');
const settingsBtn = document.getElementById('settings-btn');
const closeSettingsBtn = document.getElementById('close-settings');

const SETTINGS_TAB_META = {
    general: {
        en: { title: 'General', sub: 'Configure agent execution, permissions, and input behavior.' },
        id: { title: 'Umum', sub: 'Atur eksekusi agen otonom, izin keamanan, dan perilaku input.' }
    },
    application: {
        en: { title: 'Application', sub: 'Autonomous Agent capabilities, optional modules, language, and notifications.' },
        id: { title: 'Aplikasi', sub: 'Kemampuan Agen otonom, modul opsional, bahasa antarmuka, dan notifikasi.' }
    },
    theme: {
        en: { title: 'Appearance', sub: 'Customize Light / Dark theme presets and surface accents.' },
        id: { title: 'Tampilan', sub: 'Sesuaikan tema Terang / Gelap dan aksen antarmuka.' }
    },
    model: {
        en: { title: 'Models & API Keys', sub: 'Manage your ShiroHaru plan, tiers, Personal Key (Free plan), local models, and connectors.' },
        id: { title: 'Model & Kunci API', sub: 'Kelola paket ShiroHaru, tier, Personal Key (paket Free), model lokal, dan konektor.' }
    },
    skills: {
        en: { title: 'Skills & Rules', sub: 'Inspect discovered global and project /skills and workspace rules.' },
        id: { title: 'Skills & Aturan', sub: 'Lihat daftar /skills global maupun project dan aturan workspace.' }
    },
    automations: {
        en: { title: 'Automations', sub: 'Schedule recurring autonomous agent tasks and background monitoring.' },
        id: { title: 'Otomatisasi', sub: 'Jadwalkan tugas agen otonom berulang dan pemantauan latar.' }
    },
    account: {
        en: { title: 'Account & Sync', sub: 'Sign in with Google, manage usage quota, and workspace identity.' },
        id: { title: 'Akun & Sinkronisasi', sub: 'Masuk dengan Google, kelola kuota pemakaian, dan identitas workspace.' }
    },
    storage: {
        en: { title: 'Storage', sub: 'Managed temporary files, chat attachments, and auto-cleanup rules.' },
        id: { title: 'Penyimpanan', sub: 'Kelola file sementara, lampiran chat, dan aturan pembersihan otomatis.' }
    },
    browsers: {
        en: { title: 'Browsers', sub: 'Built-in browser default, detected PC browsers, and safety controls.' },
        id: { title: 'Browser', sub: 'Browser bawaan default, browser PC terdeteksi, dan kontrol keamanan.' }
    },
    api: {
        en: { title: 'Server Endpoints', sub: 'Local ShiroHaru REST gateway configuration.' },
        id: { title: 'Endpoint Server', sub: 'Konfigurasi gateway REST lokal ShiroHaru.' }
    }
};

function getSettingsTabMeta(tab) {
    const entry = SETTINGS_TAB_META[tab];
    if (!entry) return { title: tab, sub: '' };
    return entry[currentLang === 'id' ? 'id' : 'en'] || entry.en;
}

function refreshActiveSettingsHeader() {
    const activeBtn = document.querySelector('#settings-modal .tab-btn.active');
    if (!activeBtn) return;
    const tab = activeBtn.getAttribute('data-tab') || 'general';
    const meta = getSettingsTabMeta(tab);
    const titleEl = document.getElementById('settings-title');
    const subEl = document.getElementById('settings-pane-subtitle');
    if (titleEl) titleEl.textContent = meta.title;
    if (subEl) subEl.textContent = meta.sub;
}

function switchSettingsTab(tabName) {
    let tab = (tabName || 'general').trim();
    if (tab === 'agent' || tab === 'permissions') tab = 'general';
    if (tab === 'user' || tab === 'ai') tab = 'account';
    if (tab === 'privacy') tab = 'application';
    const targetBtn = document.querySelector(`#settings-modal .tab-btn[data-tab="${tab}"]`);
    const targetPanel = document.getElementById(`${tab}-tab`);
    if (targetBtn && targetPanel) {
        document.querySelectorAll('#settings-modal .tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('#settings-modal .tab-content').forEach(c => c.classList.remove('active'));
        targetBtn.classList.add('active');
        targetPanel.classList.add('active');
        const meta = getSettingsTabMeta(tab);
        const titleEl = document.getElementById('settings-title');
        const subEl = document.getElementById('settings-pane-subtitle');
        if (titleEl) titleEl.textContent = meta.title;
        if (subEl) subEl.textContent = meta.sub;
        if (tab === 'api') loadApiKey();
        if (tab === 'skills' && typeof loadSkillsList === 'function') loadSkillsList();
        if (tab === 'automations' && typeof loadAutomationsList === 'function') loadAutomationsList();
        if (tab === 'model' && typeof loadProviderSettings === 'function') loadProviderSettings();
        if (tab === 'storage' && typeof loadStorageSettingsUI === 'function') loadStorageSettingsUI();
        if (tab === 'browsers' && typeof loadBrowsersSettingsUI === 'function') loadBrowsersSettingsUI();
        if (tab === 'account') {
            if (typeof loadAuthSession === 'function') Promise.resolve(loadAuthSession()).catch(() => {});
            if (typeof loadUsageQuota === 'function') loadUsageQuota();
            if (typeof loadGeminiBridgeStatus === 'function') loadGeminiBridgeStatus(false);
        }
        if (tab === 'application') { if (typeof loadAgentPrefs === 'function') loadAgentPrefs(); if (typeof loadGeminiBridgeStatus === 'function') loadGeminiBridgeStatus(false); }
    }
}

function openSettings(defaultTab) {
    const modalEl = document.getElementById('settings-modal') || (typeof settingsModal !== 'undefined' ? settingsModal : null);
    if (!modalEl) return;
    modalEl.classList.remove('hidden');
    modalEl.style.removeProperty('display');
    modalEl.style.removeProperty('pointer-events');
    modalEl.style.removeProperty('visibility');
    switchSettingsTab(typeof defaultTab === 'string' && defaultTab ? defaultTab : 'general');
    loadProfiles();
    loadModels();
    loadPrivacySettings();
    loadMoeSettings();
    loadAgentSettings();
    if (typeof loadProviderSettings === 'function') loadProviderSettings();
    if (typeof loadAuthSession === 'function') loadAuthSession();
    if (typeof loadProjectsList === 'function') loadProjectsList();
    if (typeof loadSkillsList === 'function') loadSkillsList();
    if (typeof syncOptionalFeatureTogglesUI === 'function') syncOptionalFeatureTogglesUI();
    setTimeout(() => {
        initModalTabsScroll();
    }, 40);
}

function closeSettings() {
    const modalEl = document.getElementById('settings-modal') || (typeof settingsModal !== 'undefined' ? settingsModal : null);
    if (modalEl) modalEl.classList.add('hidden');
}

async function loadProfiles() {
    try {
        const response = await fetch('/api/profile');
        const data = await response.json();
        
        userProfile = data.user;
        aiProfile = data.ai;
        
        if (data.user) {
            const userNameInput = document.getElementById('user-name');
            if (userNameInput) {
                userNameInput.value = (data.user.name && data.user.name !== 'Kakak') ? data.user.name : '';
            }
            const userDescInput = document.getElementById('user-desc');
            if (userDescInput) {
                userDescInput.value = data.user.description || '';
            }
            if (data.user.image) {
                const preview = document.getElementById('user-preview');
                if (preview) {
                    preview.innerHTML = `<img src="data:${data.user.image_mime};base64,${data.user.image}" alt="Profil Pengguna">`;
                }
            }
        }
        
        if (data.ai) {
            const aiNameInput = document.getElementById('ai-name');
            if (aiNameInput) {
                aiNameInput.value = (data.ai.name && data.ai.name !== 'Shiro') ? data.ai.name : 'ShiroHaru';
            }
            const aiDescInput = document.getElementById('ai-desc');
            if (aiDescInput) {
                aiDescInput.value = data.ai.description || '';
            }
            if (data.ai.image) {
                const preview = document.getElementById('ai-preview');
                if (preview) {
                    preview.innerHTML = `<img src="data:${data.ai.image_mime};base64,${data.ai.image}" alt="Profil Shiro">`;
                }
            }
        }
        updateTypingIndicatorAvatar();
    } catch (error) {
        console.error('Error loading profiles:', error);
    }
}

async function saveProfile(type) {
    const payload = { type };
    let imageFile = null;
    if (type === 'user') {
        payload.name = document.getElementById('user-name')?.value || '';
        payload.description = document.getElementById('user-desc')?.value || '';
        imageFile = document.getElementById('user-image')?.files?.[0] || null;
    } else {
        payload.name = document.getElementById('ai-name')?.value || 'ShiroHaru';
        payload.description = document.getElementById('ai-desc')?.value || '';
        imageFile = document.getElementById('ai-image')?.files?.[0] || null;
    }

    if (imageFile) {
        try {
            const dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ''));
                reader.onerror = reject;
                reader.readAsDataURL(imageFile);
            });
            const commaIdx = dataUrl.indexOf(',');
            if (commaIdx > 0) {
                payload.image = dataUrl.slice(commaIdx + 1);
                payload.image_mime = imageFile.type || 'image/png';
            }
        } catch (_) {}
    }

    try {
        const response = await fetch('/api/profile/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (data.success) {
            showToast(type === 'user' ? 'Profil pengguna berhasil disimpan.' : 'Instruksi asisten berhasil disimpan.');
            loadProfiles();
        } else {
            showToast(data.error || 'Gagal menyimpan profil');
        }
    } catch (error) {
        console.error('Error saving profile:', error);
        showToast('Gagal menyimpan profil');
    }
}

document.querySelectorAll('#settings-modal .tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        const clickedBtn = e.target.closest('.tab-btn');
        if (!clickedBtn || !clickedBtn.dataset.tab) return;
        switchSettingsTab(clickedBtn.dataset.tab);
    });
});

async function loadApiKey() {
    const input = document.getElementById('active-api-key-input');
    if (!input) return;
    try {
        const res = await fetch('/api/key');
        if (res.ok) {
            const data = await res.json();
            input.value = data.api_key || '';
            const origin = window.location.origin;
            const elV1 = document.getElementById('endpoint-v1-url');
            const elV2 = document.getElementById('endpoint-v2-url');
            const elV3 = document.getElementById('endpoint-v3-url');
            if (elV1) elV1.textContent = `${origin}/v1`;
            if (elV2) elV2.textContent = `${origin}/v2`;
            if (elV3) elV3.textContent = `${origin}/v3`;
        }
    } catch (e) {
        console.error('Error loading API key:', e);
    }
}

function copyApiKey() {
    const input = document.getElementById('active-api-key-input');
    if (!input || !input.value) return;
    navigator.clipboard.writeText(input.value).then(() => {
        showToast('API Key berhasil disalin');
    }).catch(() => {
        input.select();
        document.execCommand('copy');
        showToast('API Key berhasil disalin');
    });
}

function copyEndpointUrl(path) {
    const fullUrl = window.location.origin + path;
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(fullUrl).then(() => {
            showToast(`URL ${fullUrl} berhasil disalin`);
        }).catch(() => {
            fallbackCopyEndpoint(fullUrl);
        });
    } else {
        fallbackCopyEndpoint(fullUrl);
    }
}

function fallbackCopyEndpoint(fullUrl) {
    const tempInput = document.createElement('input');
    tempInput.value = fullUrl;
    document.body.appendChild(tempInput);
    tempInput.select();
    try {
        document.execCommand('copy');
        showToast(`URL ${fullUrl} berhasil disalin`);
    } catch (e) {
        showToast(`URL: ${fullUrl}`);
    }
    document.body.removeChild(tempInput);
}

async function regenerateApiKey() {
    const btn = document.getElementById('btn-regen-key');
    const input = document.getElementById('active-api-key-input');
    if (btn) btn.disabled = true;
    try {
        const res = await fetch('/api/key/regenerate', { method: 'POST' });
        if (res.ok) {
            const data = await res.json();
            if (input) input.value = data.api_key;
            showToast('API Key baru berhasil dibuat');
        } else {
            showToast('Gagal membuat API Key');
        }
    } catch (e) {
        console.error('Error regenerating API key:', e);
        showToast('Error: ' + e.message);
    } finally {
        if (btn) btn.disabled = false;
    }
}

const userImageEl = document.getElementById('user-image');
if (userImageEl) {
    userImageEl.addEventListener('change', (e) => {
        const file = e.target.files[0];
        const filenameEl = document.getElementById('user-image-filename');
        if (file) {
            if (filenameEl) {
                filenameEl.textContent = file.name;
                filenameEl.style.color = 'var(--text-primary)';
            }
            const reader = new FileReader();
            reader.onload = (event) => {
                const preview = document.getElementById('user-preview');
                if (preview) preview.innerHTML = `<img src="${event.target.result}" alt="Pratinjau Profil">`;
            };
            reader.readAsDataURL(file);
        } else {
            if (filenameEl) {
                filenameEl.textContent = t('no_file_chosen') || 'Belum ada berkas dipilih';
                filenameEl.style.color = 'var(--text-muted)';
            }
        }
    });
}

const aiImageEl = document.getElementById('ai-image');
if (aiImageEl) {
    aiImageEl.addEventListener('change', (e) => {
        const file = e.target.files[0];
        const filenameEl = document.getElementById('ai-image-filename');
        if (file) {
            if (filenameEl) {
                filenameEl.textContent = file.name;
                filenameEl.style.color = 'var(--text-primary)';
            }
            const reader = new FileReader();
            reader.onload = (event) => {
                const preview = document.getElementById('ai-preview');
                if (preview) preview.innerHTML = `<img src="${event.target.result}" alt="Pratinjau Avatar">`;
            };
            reader.readAsDataURL(file);
        } else {
            if (filenameEl) {
                filenameEl.textContent = t('no_file_chosen') || 'Belum ada berkas dipilih';
                filenameEl.style.color = 'var(--text-muted)';
            }
        }
    });
}

// --- Media & Real-Time Camera Management ---
const imageFileInput = document.getElementById('image-file-input');
const uploadImageBtn = document.getElementById('upload-image-btn');
const openCameraBtn = document.getElementById('open-camera-btn');
const imagePreviewBar = document.getElementById('image-preview-bar');
const imagePreviewThumb = document.getElementById('image-preview-thumb');
const imagePreviewName = document.getElementById('image-preview-name');
const removeImageBtn = document.getElementById('remove-image-btn');

const cameraModal = document.getElementById('camera-modal');
const closeCameraModalBtn = document.getElementById('close-camera-modal');
const cameraVideo = document.getElementById('camera-video');
const cameraCanvas = document.getElementById('camera-canvas');
const capturePhotoBtn = document.getElementById('capture-photo-btn');
const switchCameraBtn = document.getElementById('switch-camera-btn');
const cameraPlaceholder = document.getElementById('camera-placeholder');

let cameraStream = null;
let currentCameraFacing = 'user';

const MULTI_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tiff']);
const MULTI_VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv', '.avi', '.flv', '.wmv', '.m4v', '.mpeg', '.mpg', '.gif']);

function getFileExtLower(filename) {
    const name = String(filename || '').toLowerCase();
    const dot = name.lastIndexOf('.');
    return dot >= 0 ? name.slice(dot) : '';
}

function isImageFileObj(file) {
    if (!file) return false;
    const ext = getFileExtLower(file.name);
    if (MULTI_IMAGE_EXTS.has(ext)) return true;
    const mime = String(file.type || '').toLowerCase();
    return mime.startsWith('image/') && ext !== '.gif';
}

function isVideoFileObj(file, preferVideo = false) {
    if (!file) return false;
    const ext = getFileExtLower(file.name);
    if (MULTI_VIDEO_EXTS.has(ext)) return true;
    const mime = String(file.type || '').toLowerCase();
    if (mime.startsWith('video/')) return true;
    return preferVideo && mime.startsWith('image/gif');
}

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (ev) => resolve(ev.target.result);
        reader.onerror = () => reject(new Error(`Gagal membaca ${file.name}`));
        reader.readAsDataURL(file);
    });
}

let expandedAttachedDocIdx = -1;

function convertAttachedDocToText(index) {
    if (index < 0 || index >= attachedDocuments.length) return;
    const doc = attachedDocuments[index];
    const rawText = String(doc && doc.text ? doc.text : '');
    if (!rawText) return;

    expandedAttachedDocIdx = -1;
    removeAttachedDocument(index);

    if (userInput) {
        const existing = userInput.value || '';
        const sep = existing && !existing.endsWith('\n') ? '\n' : '';
        userInput.value = existing ? (existing + sep + rawText) : rawText;
        adjustInputHeight();
        userInput.focus();
        try {
            userInput.selectionStart = userInput.selectionEnd = userInput.value.length;
        } catch (_) {}
    }
    updateComposerSendButton();
    if (typeof showToast === 'function') {
        showToast(t('pasted_converted_toast'));
    }
}

function toggleAttachedDocPreview(index) {
    expandedAttachedDocIdx = (expandedAttachedDocIdx === index) ? -1 : index;
    renderAttachmentPreviewBars();
}

function renderAttachmentChipList(barEl, items, kind) {
    if (!barEl) return;
    const uploadingItems = pendingUploads.filter((u) => u.kind === kind);
    const hasItems = Array.isArray(items) && items.length > 0;
    if (!hasItems && uploadingItems.length === 0) {
        barEl.classList.add('hidden');
        barEl.innerHTML = '';
        return;
    }

    barEl.classList.remove('hidden');
    barEl.innerHTML = '';

    const strip = document.createElement('div');
    strip.className = 'multi-attach-strip';

    uploadingItems.forEach((uItem) => {
        const chip = document.createElement('div');
        chip.className = `attach-chip attach-chip-${kind} is-uploading`;

        const icon = document.createElement('span');
        icon.className = 'attach-chip-icon';
        icon.innerHTML = '<span class="ag-spinner-ring" aria-hidden="true"></span>';
        chip.appendChild(icon);

        const info = document.createElement('div');
        info.className = 'attach-chip-info';

        const title = document.createElement('span');
        title.className = 'attach-chip-name';
        title.textContent = uItem.name || 'file';
        title.title = title.textContent;
        info.appendChild(title);

        const sub = document.createElement('span');
        sub.className = 'attach-chip-sub';
        sub.textContent = uItem.kind === 'video'
            ? t('uploading_video')
            : (uItem.kind === 'image' ? t('uploading_image') : t('uploading_file'));
        info.appendChild(sub);
        chip.appendChild(info);

        const bar = document.createElement('div');
        bar.className = 'attach-upload-progress';
        chip.appendChild(bar);
        strip.appendChild(chip);
    });

    (items || []).forEach((item, idx) => {
        const chip = document.createElement('div');
        const playUrl = kind === 'video' ? (item.blobUrl || item.url || '') : (kind === 'image' ? (item.dataUrl || '') : '');
        const isClickableDoc = Boolean(kind === 'document' && item && item.text);
        const isPlayable = Boolean((playUrl && (kind === 'video' || kind === 'image')) || isClickableDoc);
        const isExpandedDoc = Boolean(isClickableDoc && expandedAttachedDocIdx === idx);
        chip.className = `attach-chip attach-chip-${kind}${isPlayable ? ' is-clickable' : ''}${item && item.is_pasted ? ' is-pasted-doc' : ''}${isExpandedDoc ? ' is-expanded' : ''}`;
        if (kind === 'video' && playUrl) {
            chip.title = t('click_to_play_video');
            chip.addEventListener('click', () => openVideoLightbox(playUrl, item.filename || item.name || t('video_preview')));
        } else if (kind === 'image' && item.dataUrl) {
            chip.addEventListener('click', () => openImageLightbox(item.dataUrl, item.name || t('image_preview')));
        } else if (isClickableDoc) {
            chip.title = t('click_for_paste_hint');
            chip.addEventListener('click', () => toggleAttachedDocPreview(idx));
        }

        if (kind === 'image' && item.dataUrl) {
            const thumb = document.createElement('img');
            thumb.className = 'attach-chip-thumb';
            thumb.src = item.dataUrl;
            thumb.alt = item.name || `image-${idx + 1}`;
            chip.appendChild(thumb);
        } else {
            const icon = document.createElement('span');
            icon.className = 'attach-chip-icon';
            icon.innerHTML = kind === 'video'
                ? '<i class="ph-fill ph-play-circle"></i>'
                : '<i class="ph-fill ph-file-text"></i>';
            chip.appendChild(icon);
        }

        const info = document.createElement('div');
        info.className = 'attach-chip-info';

        const title = document.createElement('span');
        title.className = 'attach-chip-name';
        title.textContent = item.filename || item.name || `${kind}-${idx + 1}`;
        title.title = title.textContent;
        info.appendChild(title);

        const sub = document.createElement('span');
        sub.className = 'attach-chip-sub';
        if (kind === 'document') {
            const chars = item.char_count || (item.text ? item.text.length : 0);
            const ftype = item.file_type ? String(item.file_type).toUpperCase() : 'FILE';
            sub.textContent = item.is_pasted
                ? `${ftype} · ${chars.toLocaleString()} chars · ${t('click_for_paste_hint')}`
                : `${ftype} · ${chars.toLocaleString()} chars`;
        } else if (kind === 'video') {
            const extLabel = getFileExtLower(item.filename || item.name || '').replace('.', '').toUpperCase();
            const dur = item.duration_sec ? `${Number(item.duration_sec).toFixed(1)}s` : '';
            const res = item.resolution || '';
            sub.textContent = [extLabel, dur, res].filter(Boolean).join(' · ') || t('video_ready_sub');
        } else {
            sub.textContent = t('image_ready_sub');
        }
        info.appendChild(sub);
        chip.appendChild(info);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'attach-chip-remove';
        removeBtn.title = currentLang === 'en' ? 'Remove attachment' : 'Hapus lampiran';
        removeBtn.textContent = '×';
        removeBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (kind === 'image') removeAttachedImage(idx);
            else if (kind === 'document') removeAttachedDocument(idx);
            else if (kind === 'video') removeAttachedVideo(idx);
        });
        chip.appendChild(removeBtn);

        strip.appendChild(chip);
    });

    if ((items || []).length > 1) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'attach-clear-all-btn';
        clearBtn.textContent = currentLang === 'en' ? `Clear all (${items.length})` : `Hapus semua (${items.length})`;
        clearBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (kind === 'image') clearAttachedImage();
            else if (kind === 'document') clearAttachedDocument();
            else if (kind === 'video') clearAttachedVideo();
        });
        strip.appendChild(clearBtn);
    }

    barEl.appendChild(strip);

    // Claude / ChatGPT-style inline preview + opsi "Paste" di bawah berkas saat chip teks diklik
    if (kind === 'document' && expandedAttachedDocIdx >= 0 && expandedAttachedDocIdx < (items || []).length) {
        const activeDoc = items[expandedAttachedDocIdx];
        if (activeDoc && activeDoc.text) {
            const previewPanel = document.createElement('div');
            previewPanel.className = 'attach-doc-preview-panel';
            const previewSnippet = activeDoc.text.length > 1200
                ? (activeDoc.text.slice(0, 1200) + '\n...')
                : activeDoc.text;
            previewPanel.innerHTML = `
                <div class="attach-doc-preview-head">
                    <span class="attach-doc-preview-title">
                        <i class="ph ph-file-text"></i>
                        <span>${escapeHtml(activeDoc.filename || 'pasted-text.txt')}</span>
                        <span class="attach-doc-preview-meta">${Number(activeDoc.text.length).toLocaleString()} chars</span>
                    </span>
                    <button type="button" class="attach-doc-preview-close" title="${escapeHtml(t('cancel'))}">
                        <i class="ph ph-x"></i>
                    </button>
                </div>
                <pre class="attach-doc-preview-body">${escapeHtml(previewSnippet)}</pre>
                <div class="attach-doc-preview-footer">
                    <button type="button" class="attach-paste-as-text-btn" id="btn-paste-doc-as-text">
                        <i class="ph ph-clipboard-text"></i>
                        <span>${escapeHtml(t('paste_as_text_btn'))}</span>
                    </button>
                </div>
            `;
            const closeBtn = previewPanel.querySelector('.attach-doc-preview-close');
            if (closeBtn) {
                closeBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    expandedAttachedDocIdx = -1;
                    renderAttachmentPreviewBars();
                });
            }
            const pasteBtn = previewPanel.querySelector('.attach-paste-as-text-btn');
            if (pasteBtn) {
                const targetIdx = expandedAttachedDocIdx;
                pasteBtn.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    convertAttachedDocToText(targetIdx);
                });
            }
            barEl.appendChild(previewPanel);
        }
    }
}

function renderAttachmentPreviewBars() {
    renderAttachmentChipList(imagePreviewBar, attachedImages, 'image');
    renderAttachmentChipList(docPreviewBar, attachedDocuments, 'document');
    renderAttachmentChipList(document.getElementById('video-preview-bar'), attachedVideos, 'video');
    updateComposerSendButton();
}

function setAttachedImage(dataUrl, name = 'visual_input.jpg') {
    if (!dataUrl) return;
    const exists = attachedImages.some((img) => img.dataUrl === dataUrl && img.name === name);
    if (!exists) {
        attachedImages.push({ dataUrl, name });
    }
    attachedImage = attachedImages[0] || null;
    renderAttachmentPreviewBars();
}

function removeAttachedImage(index) {
    if (index < 0 || index >= attachedImages.length) return;
    attachedImages.splice(index, 1);
    attachedImage = attachedImages[0] || null;
    if (attachedImages.length === 0 && imageFileInput) imageFileInput.value = '';
    renderAttachmentPreviewBars();
}

function clearAttachedImage() {
    attachedImages = [];
    attachedImage = null;
    if (imagePreviewThumb) imagePreviewThumb.src = '';
    if (imageFileInput) imageFileInput.value = '';
    renderAttachmentPreviewBars();
}

if (removeImageBtn) {
    removeImageBtn.addEventListener('click', clearAttachedImage);
}

// --- Document Management & Multi-File Extraction ---
function setAttachedDocument(docData) {
    if (!docData) return;
    const fname = docData.filename || 'document.txt';
    const existingIdx = attachedDocuments.findIndex((d) => d.filename === fname);
    if (existingIdx >= 0) {
        attachedDocuments[existingIdx] = docData;
    } else {
        attachedDocuments.push(docData);
    }
    attachedDocument = attachedDocuments[0] || null;
    renderAttachmentPreviewBars();
    if (userInput && !userInput.value.trim()) {
        userInput.placeholder = currentLang === 'en'
            ? "Describe what to analyze or fix across all uploaded files..."
            : "Ketik perintah (Shiro akan membaca semua berkas & merancang rencana sebelum memperbaiki)...";
    }
}

function removeAttachedDocument(index) {
    if (index < 0 || index >= attachedDocuments.length) return;
    if (expandedAttachedDocIdx === index) expandedAttachedDocIdx = -1;
    else if (expandedAttachedDocIdx > index) expandedAttachedDocIdx -= 1;
    attachedDocuments.splice(index, 1);
    attachedDocument = attachedDocuments[0] || null;
    if (attachedDocuments.length === 0) {
        if (docFileInput) docFileInput.value = '';
        if (userInput) userInput.placeholder = t('input_placeholder');
    }
    renderAttachmentPreviewBars();
}

function clearAttachedDocument() {
    expandedAttachedDocIdx = -1;
    attachedDocuments = [];
    attachedDocument = null;
    if (docFileInput) docFileInput.value = '';
    if (userInput) userInput.placeholder = t('input_placeholder');
    renderAttachmentPreviewBars();
}

function setAttachedVideo(videoData) {
    if (!videoData) return;
    const fname = videoData.filename || 'video.mp4';
    const existingIdx = attachedVideos.findIndex((v) => v.filename === fname);
    if (existingIdx >= 0) {
        attachedVideos[existingIdx] = videoData;
    } else {
        attachedVideos.push(videoData);
    }
    renderAttachmentPreviewBars();
    if (userInput && !userInput.value.trim()) {
        userInput.placeholder = currentLang === 'en'
            ? "Ask Shiro to analyze the video alongside your files..."
            : "Tanyakan analisis isi video atau bandingkan dengan kode yang diunggah...";
    }
}

function removeAttachedVideo(index) {
    if (index < 0 || index >= attachedVideos.length) return;
    attachedVideos.splice(index, 1);
    renderAttachmentPreviewBars();
}

function clearAttachedVideo() {
    attachedVideos = [];
    renderAttachmentPreviewBars();
}

async function uploadMixedFiles(fileList, { preferVideo = false } = {}) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (files.length === 0) return;

    const uploadTaskPromise = (async () => {
        inFlightUploadsCount += 1;
        updateComposerSendButton();
        const localImages = [];
        const serverFiles = [];
        const localVideoBlobMap = new Map();
        const taskPendingEntries = [];

        for (const file of files) {
            const isImg = !preferVideo && isImageFileObj(file);
            const isVid = isVideoFileObj(file, preferVideo);
            const pKind = isImg ? 'image' : (isVid ? 'video' : 'document');
            const pEntry = {
                id: `${Date.now()}_${Math.random()}`,
                name: file.name,
                kind: pKind,
            };
            taskPendingEntries.push(pEntry);
            pendingUploads.push(pEntry);
            if (isImg) {
                localImages.push({ file, pendingEntry: pEntry });
            } else {
                if (isVid && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    try {
                        localVideoBlobMap.set(file.name, URL.createObjectURL(file));
                    } catch (_) {}
                }
                serverFiles.push(file);
            }
        }
        renderAttachmentPreviewBars();

        const removePendingEntry = (entry) => {
            const pIdx = pendingUploads.indexOf(entry);
            if (pIdx >= 0) pendingUploads.splice(pIdx, 1);
        };

        try {
            if (localImages.length > 0) {
                status.textContent = currentLang === 'en'
                    ? `Loading ${localImages.length} image(s)...`
                    : `Memuat ${localImages.length} gambar...`;
                for (const { file: imgFile, pendingEntry } of localImages) {
                    try {
                        const dataUrl = await readFileAsDataUrl(imgFile);
                        removePendingEntry(pendingEntry);
                        setAttachedImage(dataUrl, imgFile.name);
                    } catch (err) {
                        removePendingEntry(pendingEntry);
                        renderAttachmentPreviewBars();
                        console.error('Image read error:', err);
                        showToast(`${imgFile.name}: ${err.message || 'Gagal membaca gambar'}`);
                    }
                }
            }

            if (serverFiles.length > 0) {
                const formData = new FormData();
                serverFiles.forEach((file) => formData.append('files', file));

                const hasVideo = serverFiles.some((f) => isVideoFileObj(f, preferVideo));
                status.textContent = hasVideo
                    ? (currentLang === 'en' ? `Uploading video & files (${serverFiles.length})...` : `Mengunggah video & ${serverFiles.length} berkas...`)
                    : (currentLang === 'en' ? `Uploading ${serverFiles.length} file(s)...` : `Mengunggah ${serverFiles.length} berkas...`);

                try {
                    const res = await fetch('/api/upload/documents', {
                        method: 'POST',
                        body: formData
                    });
                    const data = await res.json();
                    taskPendingEntries.forEach(removePendingEntry);
                    if (data.success) {
                        (data.documents || []).forEach((doc) => setAttachedDocument(doc));
                        (data.images || []).forEach((img) => {
                            if (img && (img.dataUrl || img.data_url)) {
                                setAttachedImage(img.dataUrl || img.data_url, img.name || img.filename || 'image.png');
                            }
                        });
                        (data.videos || []).forEach((vid) => {
                            const blobUrl = localVideoBlobMap.get(vid.filename);
                            if (blobUrl) vid.blobUrl = blobUrl;
                            setAttachedVideo(vid);
                        });
                        if (Array.isArray(data.errors) && data.errors.length > 0) {
                            const previewErr = data.errors.slice(0, 2).join('; ');
                            showToast((currentLang === 'en' ? 'Some files could not be read: ' : 'Sebagian berkas gagal dibaca: ') + previewErr);
                        }
                    } else {
                        renderAttachmentPreviewBars();
                        showToast(`${currentLang === 'en' ? 'Upload failed' : 'Gagal mengunggah berkas'}: ${data.error || 'Format tidak didukung'}`);
                    }
                } catch (err) {
                    taskPendingEntries.forEach(removePendingEntry);
                    renderAttachmentPreviewBars();
                    console.error('Multi-file upload error:', err);
                    showToast((currentLang === 'en' ? 'Failed to upload files: ' : 'Gagal mengunggah berkas: ') + (err.message || 'Koneksi bermasalah'));
                }
            }
        } finally {
            taskPendingEntries.forEach(removePendingEntry);
            inFlightUploadsCount = Math.max(0, inFlightUploadsCount - 1);
            renderAttachmentPreviewBars();
            const totalCount = attachedDocuments.length + attachedImages.length + attachedVideos.length;
            if (!isActiveSessionGenerating() && status) {
                status.textContent = totalCount > 0
                    ? (currentLang === 'en' ? `${totalCount} attachment(s) ready` : `${totalCount} lampiran siap`)
                    : t('status_ready');
            }
            updateComposerSendButton();
        }
    })();

    activeUploadPromises.push(uploadTaskPromise);
    try {
        await uploadTaskPromise;
    } finally {
        const idxP = activeUploadPromises.indexOf(uploadTaskPromise);
        if (idxP >= 0) activeUploadPromises.splice(idxP, 1);
    }
}

async function uploadDocumentFile(file) {
    if (!file) return;
    await uploadMixedFiles([file]);
}

if (uploadDocBtn && docFileInput) {
    uploadDocBtn.addEventListener('click', () => {
        docFileInput.click();
    });

    docFileInput.addEventListener('change', (e) => {
        const files = e.target.files;
        if (files && files.length > 0) {
            uploadMixedFiles(files).finally(() => {
                docFileInput.value = '';
            });
        }
    });
}

if (removeDocBtn) {
    removeDocBtn.addEventListener('click', clearAttachedDocument);
}

// --- Auto-Convert Pasted Code/Text to Document Attachment & Clipboard Image Paste ---
function detectPastedSnippetMeta(text) {
    const trimmed = text.trim();
    const lower = trimmed.toLowerCase();
    
    if (lower.startsWith('<!doctype html') || lower.startsWith('<html') || 
        (lower.includes('<div') && lower.includes('</div>')) || 
        (lower.includes('<body') && lower.includes('</body>')) ||
        (lower.includes('<head') && lower.includes('</head>'))) {
        return { filename: 'snippet.html', ext: 'html' };
    }
    if (lower.startsWith('<svg') || (lower.includes('<svg') && lower.includes('</svg>'))) {
        return { filename: 'image.svg', ext: 'svg' };
    }
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
            JSON.parse(trimmed);
            return { filename: 'data.json', ext: 'json' };
        } catch (_) {}
    }
    if (/^\s*(#include\s+<[\w.]+>|int\s+main\s*\()/m.test(trimmed)) {
        return { filename: 'main.cpp', ext: 'cpp' };
    }
    if (/^\s*(package\s+main|func\s+\w+\s*\(|import\s+\()/m.test(trimmed)) {
        return { filename: 'main.go', ext: 'go' };
    }
    if (/^\s*(fn\s+main\s*\(|use\s+std::|pub\s+struct\s+\w+|impl\s+\w+)/m.test(trimmed)) {
        return { filename: 'main.rs', ext: 'rs' };
    }
    if (/^\s*(public\s+class\s+\w+|public\s+static\s+void\s+main)/m.test(trimmed)) {
        return { filename: 'Main.java', ext: 'java' };
    }
    if (/^\s*(<\?php|namespace\s+[\w\\]+;)/m.test(trimmed)) {
        return { filename: 'script.php', ext: 'php' };
    }
    if (/^\s*(interface\s+\w+\s*\{|type\s+\w+\s*=|export\s+interface\s+\w+)/m.test(trimmed)) {
        return { filename: 'module.ts', ext: 'ts' };
    }
    if (/^\s*(import\s+\w+|from\s+\w+\s+import|def\s+\w+\s*\(|class\s+\w+[\s:(]|if\s+__name__\s*==\s*['"]__main__['"])/m.test(trimmed)) {
        return { filename: 'script.py', ext: 'py' };
    }
    if (/^\s*([.#][\w-]+\s*\{|@media|@keyframes|:root\s*\{)/m.test(trimmed) && trimmed.includes('{') && trimmed.includes('}')) {
        return { filename: 'style.css', ext: 'css' };
    }
    if (/^\s*(const\s+\w+\s*=|let\s+\w+\s*=|var\s+\w+\s*=|function\s+\w*\s*\(|console\.(log|error|warn)\(|export\s+(default\s+)?(function|class|const))/m.test(trimmed) || /=>\s*\{/.test(trimmed)) {
        return { filename: 'script.js', ext: 'js' };
    }
    if (/^\s*(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE)\s+/i.test(trimmed)) {
        return { filename: 'query.sql', ext: 'sql' };
    }
    if (/^#+\s+.+/m.test(trimmed) || (trimmed.includes('```') && trimmed.includes('\n'))) {
        return { filename: 'document.md', ext: 'md' };
    }
    return { filename: 'pasted-text.txt', ext: 'txt' };
}

function handleLongPaste(text) {
    const meta = detectPastedSnippetMeta(text);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    
    setAttachedDocument({
        filename: meta.filename,
        text: text,
        file_type: meta.ext,
        char_count: text.length,
        url: url,
        is_pasted: true
    });

    status.textContent = currentLang === 'en'
        ? `Pasted ${text.length.toLocaleString()} chars as ${meta.filename} (click file to Paste as text).`
        : `Teks ${text.length.toLocaleString()} karakter dijadikan ${meta.filename} (klik berkas untuk opsi Paste teks langsung).`;
    setTimeout(() => {
        if (!isActiveSessionGenerating() && status && (status.textContent.includes('dijadikan') || status.textContent.includes('Pasted'))) {
            status.textContent = t('status_ready');
        }
    }, 5000);
}

if (userInput) {
    userInput.addEventListener('paste', (e) => {
        const items = (e.clipboardData || window.clipboardData)?.items;
        if (items) {
            for (let i = 0; i < items.length; i++) {
                if (items[i].type && items[i].type.indexOf('image') !== -1) {
                    const blob = items[i].getAsFile();
                    if (blob) {
                        e.preventDefault();
                        const reader = new FileReader();
                        reader.onload = (event) => {
                            setAttachedImage(event.target.result, `clipboard_image_${Date.now()}.png`);
                            status.textContent = 'Gambar dari clipboard berhasil dilampirkan.';
                        };
                        reader.readAsDataURL(blob);
                        return;
                    }
                }
            }
        }

        const pastedText = (e.clipboardData || window.clipboardData)?.getData('text');
        if (pastedText) {
            const lineCount = pastedText.split('\n').length;
            if (pastedText.length >= 1200 || (lineCount >= 25 && pastedText.length >= 400)) {
                e.preventDefault();
                handleLongPaste(pastedText);
            }
        }
    });
}

if (uploadImageBtn && imageFileInput) {
    uploadImageBtn.addEventListener('click', () => {
        imageFileInput.click();
    });

    imageFileInput.addEventListener('change', (e) => {
        const files = e.target.files;
        if (files && files.length > 0) {
            uploadMixedFiles(files).finally(() => {
                imageFileInput.value = '';
            });
        }
    });
}

// Drag & Drop multi-file / image / video upload support (aktif juga saat Shiro sedang bekerja)
const composerInputCard = document.getElementById('composer-input-card');
[composerInputCard, chatViewport].filter(Boolean).forEach((dropZone) => {
    let dragCounter = 0;
    dropZone.addEventListener('dragenter', (e) => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
            e.preventDefault();
            dragCounter += 1;
            if (composerInputCard) composerInputCard.classList.add('is-drag-over');
        }
    });
    dropZone.addEventListener('dragover', (e) => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (composerInputCard) composerInputCard.classList.add('is-drag-over');
        }
    });
    dropZone.addEventListener('dragleave', (e) => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
            dragCounter = Math.max(0, dragCounter - 1);
            if (dragCounter === 0 && composerInputCard) {
                composerInputCard.classList.remove('is-drag-over');
            }
        }
    });
    dropZone.addEventListener('drop', (e) => {
        dragCounter = 0;
        if (composerInputCard) composerInputCard.classList.remove('is-drag-over');
        const files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length > 0) {
            e.preventDefault();
            uploadMixedFiles(files);
        }
    });
});

// Camera handlers
async function startCamera() {
    if (cameraStream) {
        stopCamera();
    }
    
    if (cameraModal) cameraModal.classList.remove('hidden');
    if (cameraPlaceholder) cameraPlaceholder.classList.remove('hidden');
    if (cameraVideo) cameraVideo.classList.add('hidden');
    
    try {
        const constraints = {
            video: {
                facingMode: currentCameraFacing,
                width: { ideal: 1280 },
                height: { ideal: 720 }
            },
            audio: false
        };
        cameraStream = await navigator.mediaDevices.getUserMedia(constraints);
        if (cameraVideo) {
            cameraVideo.srcObject = cameraStream;
            cameraVideo.classList.remove('hidden');
            if (cameraPlaceholder) cameraPlaceholder.classList.add('hidden');
        }
    } catch (err) {
        console.error("Camera access error:", err);
        showToast("Tidak dapat mengakses kamera: " + (err.message || "Izin kamera ditolak."));
        closeCamera();
    }
}

function stopCamera() {
    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
    }
    if (cameraVideo) {
        cameraVideo.srcObject = null;
    }
}

function closeCamera() {
    stopCamera();
    if (cameraModal) cameraModal.classList.add('hidden');
}

if (openCameraBtn) openCameraBtn.addEventListener('click', () => {
    startCamera();
});
if (closeCameraModalBtn) closeCameraModalBtn.addEventListener('click', closeCamera);

if (switchCameraBtn) {
    switchCameraBtn.addEventListener('click', () => {
        currentCameraFacing = currentCameraFacing === 'user' ? 'environment' : 'user';
        startCamera();
    });
}

if (capturePhotoBtn && cameraVideo && cameraCanvas) {
    capturePhotoBtn.addEventListener('click', () => {
        if (!cameraStream) return;
        const video = cameraVideo;
        const canvas = cameraCanvas;
        canvas.width = video.videoWidth || 640;
        canvas.height = video.videoHeight || 480;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        setAttachedImage(dataUrl, `kamera_${new Date().toISOString().slice(11,19).replace(/:/g,'-')}.jpg`);
        closeCamera();
    });
}

function syncLyraTierUI(enabled, tierId = null) {
    isLyraActive = Boolean(enabled);
    if (tierId && LYRA_TIER_LABELS[tierId]) {
        activeLyraTier = tierId;
    }

    const picker = document.getElementById('lyra-tier-picker');
    const btn = document.getElementById('lyra-tier-btn');
    const labelEl = document.getElementById('lyra-tier-current-label');
    if (picker) {
        picker.classList.toggle('hidden', !isLyraActive);
    }
    if (btn) {
        btn.disabled = Boolean(isAnySessionRunning());
        btn.classList.remove('is-loading');
    }
    if (labelEl) {
        labelEl.textContent = LYRA_TIER_LABELS[activeLyraTier] || LYRA_TIER_LABELS.high;
    }
    document.querySelectorAll('#lyra-tier-menu .lyra-tier-option').forEach((opt) => {
        const isSel = opt.dataset.tier === activeLyraTier;
        opt.classList.toggle('active', isSel);
        opt.setAttribute('aria-selected', isSel ? 'true' : 'false');
    });
    if (!isLyraActive) {
        toggleLyraTierMenu(false);
    }
}

function toggleLyraTierMenu(forceState = null) {
    const menu = document.getElementById('lyra-tier-menu');
    const btn = document.getElementById('lyra-tier-btn');
    if (!menu || !btn) return;
    const isCurrentlyOpen = !menu.classList.contains('hidden');
    const shouldOpen = typeof forceState === 'boolean' ? forceState : !isCurrentlyOpen;
    menu.classList.toggle('hidden', !shouldOpen);
    btn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
}

function selectLyraTier(tierId) {
    if (!tierId || !LYRA_TIER_LABELS[tierId]) return;
    toggleLyraTierMenu(false);
    const changed = tierId !== activeLyraTier;
    activeLyraTier = tierId;
    try {
        localStorage.setItem('shiro_lyra_tier', tierId);
    } catch (_) {}
    syncLyraTierUI(true, tierId);
    if (typeof syncLyraSubmenuSelection === 'function') syncLyraSubmenuSelection();
    if (typeof closeAgModelMenu === 'function') closeAgModelMenu();

    if (shiroProvidersState) {
        shiroProvidersState.active_tier = tierId;
        renderCommercialModelUI();
    }
    if (changed) {
        showToast(`Tier: ${LYRA_TIER_LABELS[tierId] || tierId}`);
    }

    fetch('/api/models/context-tier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: tierId, defer_reload: true })
    }).catch((err) => {
        console.warn('[Context Tier] Background sync failed:', err);
    });
}

function initLyraTierPicker() {
    const picker = document.getElementById('lyra-tier-picker');
    const btn = document.getElementById('lyra-tier-btn');
    if (!picker || !btn || picker.dataset.bound === '1') return;
    picker.dataset.bound = '1';

    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (btn.disabled) return;
        toggleLyraTierMenu();
    });

    picker.querySelectorAll('.lyra-tier-option').forEach((opt) => {
        opt.addEventListener('click', (e) => {
            e.stopPropagation();
            selectLyraTier(opt.dataset.tier);
        });
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('#lyra-tier-picker')) {
            toggleLyraTierMenu(false);
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            toggleLyraTierMenu(false);
        }
    });
}

function renderLocalGgufSelector(localGgufState = null) {
    const select = document.getElementById('model-select');
    const modelDescText = document.getElementById('model-desc-text');
    const unloadBtn = document.getElementById('unload-local-gguf-btn');
    const removeBtn = document.getElementById('remove-local-gguf-btn');
    const state = localGgufState || window.__shiroLocalGgufState || { active_path: '', models: [] };
    window.__shiroLocalGgufState = state;
    const list = Array.isArray(state.models) ? state.models : [];
    const activePath = String(state.active_path || '');
    const runtimeStatus = state.runtime_status || {};

    if (unloadBtn) {
        unloadBtn.classList.toggle('hidden', !activePath);
    }
    if (removeBtn) {
        removeBtn.classList.toggle('hidden', list.length === 0);
    }
    if (!select) return;

    select.innerHTML = '';
    if (list.length === 0) {
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = '-- Pilih file .gguf melalui Browse --';
        select.appendChild(emptyOpt);
        if (modelDescText) modelDescText.textContent = 'Belum ada file .gguf lokal dipilih. Klik "Browse .gguf..." untuk menambahkan.';
        return;
    }

    if (!activePath) {
        const idleOpt = document.createElement('option');
        idleOpt.value = '';
        idleOpt.textContent = '-- Tidak ada model lokal aktif (Mode Default) --';
        idleOpt.selected = true;
        select.appendChild(idleOpt);
    }

    for (const item of list) {
        const opt = document.createElement('option');
        opt.value = item.path;
        const sz = item.size_gb ? ` (${item.size_gb} GB)` : '';
        opt.textContent = `${item.name || item.path}${sz}`;
        if (item.path === activePath) {
            opt.selected = true;
            if (modelDescText) {
                const rtNote = runtimeStatus.status === 'ready' ? ' · Aktif (Ready)' : '';
                modelDescText.textContent = `${item.name || item.path} - Local · ${item.path}${sz}${rtNote}`;
            }
        }
        select.appendChild(opt);
    }
    if (!activePath && modelDescText) {
        modelDescText.textContent = 'Tidak ada model lokal yang dimuat. Daftar model kembali normal default — pilih model di atas untuk memuatnya.';
    }
}

async function browseLocalGgufModel(btnEl = null) {
    const modelDescText = document.getElementById('model-desc-text');
    const origBtnHtml = btnEl ? btnEl.innerHTML : '';
    try {
        if (!window.shiroDesktop || typeof window.shiroDesktop.selectFile !== 'function') {
            showToast('File picker hanya tersedia di aplikasi desktop.');
            return;
        }
        const picked = await window.shiroDesktop.selectFile({
            title: 'Select Local GGUF Model (.gguf)',
            filters: [{ name: 'GGUF Model Files', extensions: ['gguf'] }],
        });
        const chosenPath = typeof picked === 'string'
            ? picked.trim()
            : (picked?.path || picked?.filePath || (Array.isArray(picked?.paths) ? picked.paths[0] : '') || (Array.isArray(picked?.filePaths) ? picked.filePaths[0] : '') || '');
        if (!chosenPath || picked?.canceled || picked?.cancelled) return;

        if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = 'Memuat...';
        }
        if (modelDescText) modelDescText.textContent = `Memuat model lokal: ${chosenPath}...`;
        showToast('Memuat model .gguf lokal ke runtime...');

        const res = await fetch('/api/models/local/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: chosenPath }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            if (modelDescText) modelDescText.textContent = data.error || 'Gagal memuat file .gguf.';
            showToast(data.error || 'Gagal memuat file .gguf.');
            return;
        }
        if (shiroProvidersState && data.active_model_id) {
            shiroProvidersState.active_model_id = data.active_model_id;
        }
        await loadModels();
        showToast(`Model lokal aktif: ${data.display_label || `${data.added?.name || chosenPath} - Local`}`);
    } catch (err) {
        if (modelDescText) modelDescText.textContent = 'Gagal memuat file .gguf: ' + err.message;
        showToast('Gagal memilih file .gguf: ' + err.message);
    } finally {
        if (btnEl) {
            btnEl.disabled = false;
            if (origBtnHtml) btnEl.innerHTML = origBtnHtml;
        }
    }
}

async function selectLocalGgufModel(filePath) {
    if (!filePath) return;
    const selectEl = document.getElementById('model-select');
    const modelDescText = document.getElementById('model-desc-text');
    try {
        if (selectEl) selectEl.disabled = true;
        if (modelDescText) modelDescText.textContent = `Mengganti model lokal ke: ${filePath}...`;
        showToast('Memuat ulang runtime untuk model lokal...');
        const res = await fetch('/api/models/local/select', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: filePath }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
            if (shiroProvidersState && data.active_model_id) {
                shiroProvidersState.active_model_id = data.active_model_id;
            }
            await loadModels();
            showToast(`Model lokal aktif: ${data.display_label || 'Model - Local'}`);
        } else {
            if (modelDescText) modelDescText.textContent = data.error || 'Gagal memuat model .gguf.';
            showToast(data.error || 'Gagal memuat model .gguf.');
            await loadModels();
        }
    } catch (e) {
        showToast('Gagal memilih model .gguf: ' + e.message);
    } finally {
        if (selectEl) selectEl.disabled = false;
    }
}

async function unloadLocalGgufModel() {
    try {
        const res = await fetch('/api/models/local/unload', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
            if (shiroProvidersState && data.active_model_id) {
                shiroProvidersState.active_model_id = data.active_model_id;
            }
            await loadModels();
            showToast('Model lokal dinonaktifkan. Kembali ke daftar model bawaan.');
        } else {
            showToast(data.error || 'Gagal menonaktifkan model lokal.');
        }
    } catch (e) {
        showToast('Gagal menonaktifkan model lokal: ' + e.message);
    }
}

async function removeLocalGgufModel() {
    const sel = document.getElementById('model-select');
    const targetPath = sel?.value || window.__shiroLocalGgufState?.active_path || window.__shiroLocalGgufState?.models?.[0]?.path || '';
    if (!targetPath) return;
    try {
        const res = await fetch('/api/models/local', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: targetPath }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
            if (shiroProvidersState && data.active_model_id) {
                shiroProvidersState.active_model_id = data.active_model_id;
            }
            await loadModels();
            showToast('File .gguf dihapus dari daftar.');
        } else {
            showToast(data.error || 'Gagal menghapus model .gguf.');
        }
    } catch (e) {
        showToast('Gagal menghapus model .gguf: ' + e.message);
    }
}

function isWebShellRuntime() {
    try {
        return Boolean(typeof document !== 'undefined' && document.body && document.body.classList.contains('web-shell') && !window.shiroDesktop);
    } catch (_) {
        return false;
    }
}

// Load server models catalog, tiers, and local GGUF registry
async function loadModels() {
    try {
        const response = await fetch('/api/models');
        const data = await response.json();
        window.__shiroModelsCatalog = data;

        const isWebResp = !Array.isArray(data.models) && (data.current_model_display_name || Array.isArray(data.available_models) || isWebShellRuntime());
        if (isWebResp) {
            const avail = Array.isArray(data.available_models) ? data.available_models : [];
            const infoMap = (data.model_info && typeof data.model_info === 'object') ? data.model_info : {};
            const webModels = avail.map((rawPath, idx) => {
                const info = infoMap[rawPath] || {};
                const disp = info.name || getModelDisplayName(rawPath, infoMap) || `Model ${idx + 1}`;
                return {
                    id: rawPath,
                    raw_path: rawPath,
                    label: disp,
                    provider: 'shiroharu',
                    tier: 'shiroharu',
                    context_tiers: ['low', 'medium', 'high', 'extra_high', 'ultra_high', 'orchestrator'],
                    personal_key_allowed: false,
                    access: 'included',
                    expires_at: null,
                    variants: [],
                };
            });
            if (!webModels.length && data.current_model_display_name) {
                const activeId = data.current_model || data.current_model_display_name;
                webModels.push({
                    id: activeId,
                    raw_path: data.current_model || '',
                    label: data.current_model_display_name,
                    provider: 'shiroharu',
                    tier: 'shiroharu',
                    context_tiers: ['low', 'medium', 'high', 'extra_high', 'ultra_high', 'orchestrator'],
                    personal_key_allowed: false,
                    access: 'included',
                    expires_at: null,
                    variants: [],
                });
            }
            const savedTier = (() => {
                try { return localStorage.getItem('shiro_lyra_tier') || ''; } catch (_) { return ''; }
            })();
            const resolvedTier = data.active_tier || data.lyra_tier || savedTier || activeLyraTier || 'high';
            activeLyraTier = resolvedTier;
            shiroEntitlementsState = {
                plan: 'web',
                user: { plan: 'web', role: 'user' },
                models: webModels.length ? webModels : SHIRO_DEFAULT_MODELS.filter(m => m.provider === 'shiroharu').map(m => ({ ...m, access: 'included' })),
                tiers: SHIRO_DEFAULT_TIERS.reduce((acc, t) => { acc[t.id] = t; return acc; }, {}),
            };
            shiroProvidersState = {
                ...(shiroProvidersState || {}),
                active_model_id: data.current_model || webModels[0]?.id || 'shiroharu-lyra2',
                active_tier: resolvedTier,
                model_variants: {},
            };
            isLyraActive = Boolean(data.is_lyra_active !== false);
            syncLyraTierUI(true, resolvedTier);
            renderCommercialModelUI();
            return;
        }

        if (Array.isArray(data.models) && data.models.length) {
            shiroEntitlementsState = {
                ...(shiroEntitlementsState || {}),
                models: data.models,
                tiers: data.tiers_map || data.tiers || shiroEntitlementsState?.tiers,
            };
        }
        if (shiroProvidersState && data.active_model_id) {
            shiroProvidersState.active_model_id = data.active_model_id;
            if (data.model_variants) {
                shiroProvidersState.model_variants = data.model_variants;
            }
        }
        renderLocalGgufSelector(data.local_gguf || { active_path: '', models: [] });

        const resolvedTier = data.active_tier || data.lyra_tier || activeLyraTier || 'ultra_high';
        syncLyraTierUI(true, resolvedTier);
        renderCommercialModelUI();
        loadMoeSettings();
    } catch (error) {
        console.error('Error loading models:', error);
    }
}

async function loadMoeSettings() {
    try {
        const res = await fetch('/api/moe');
        if (!res.ok) return;
        const data = await res.json();
        const select = document.getElementById('moe-mode-select');
        const desc = document.getElementById('moe-desc-text');
        if (select && data.mode) {
            select.value = data.mode;
        }
        if (desc) {
            const expertName = data.vision_expert_path ? data.vision_expert_path.split('/').pop().replace('.gguf', '') : 'Belum terdeteksi di folder model/';
            const loadedBadge = data.vision_expert_loaded ? ' (Dimuat di VRAM)' : ' (Standby)';
            desc.innerHTML = `<strong>Mode:</strong> <code>${data.mode}</code> · Visual Expert: <strong>${expertName}</strong>${data.vision_expert_loaded ? loadedBadge : ''}`;
        }
    } catch (e) {
        console.error('Error loading MoE settings:', e);
    }
}

async function saveMoeSettings() {
    const select = document.getElementById('moe-mode-select');
    if (!select) return;
    const mode = select.value;
    try {
        const res = await fetch('/api/moe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: mode })
        });
        const data = await res.json();
        if (res.ok && (data.success || data.mode)) {
            const modeName = data.mode || mode;
            showToast(currentLang === 'en' ? `Vision MoE mode saved: ${modeName}` : `Mode MoE berhasil disimpan: ${modeName}`);
            loadMoeSettings();
        } else {
            showToast((currentLang === 'en' ? 'Failed to save MoE: ' : 'Gagal menyimpan MoE: ') + (data.error || 'Unknown error'));
        }
    } catch (e) {
        showToast(`Error: ${e.message}`);
    }
}

async function switchModel() {
    const select = document.getElementById('model-select');
    const selectedModel = select.value;
    
    if (!selectedModel) {
        showToast('Silakan pilih model terlebih dahulu');
        return;
    }
    
    const modelName = getModelDisplayName(selectedModel);
    const status = document.getElementById('status');
    status.textContent = 'Sedang memuat model...';
    
    try {
        const response = await fetch('/api/models/switch', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ model: selectedModel })
        });
        
        const data = await response.json();
        
        if (data.success) {
            const shownName = data.display_name || modelName;
            const visionTag = data.has_vision ? ' (Vision Aktif)' : '';
            showToast(`Model berhasil dialihkan ke ${shownName}${visionTag}`);
            status.textContent = 'Model berhasil dialihkan';
            
            setTimeout(() => {
                loadModels();
                if (!isActiveSessionGenerating() && status) {
                    status.textContent = 'Siap';
                }
            }, 600);
        } else {
            showToast(`Error: ${data.error}`);
            status.textContent = 'Gagal beralih model';
        }
    } catch (error) {
        console.error('Error switching model:', error);
        showToast(`Error: ${error.message}`);
        status.textContent = 'Error';
    }
}

settingsBtn.addEventListener('click', openSettings);
closeSettingsBtn.addEventListener('click', closeSettings);
settingsModal.addEventListener('click', (e) => {
    if (e.target === settingsModal) closeSettings();
});

// --- Neural Workflow Modal (Real-Time Pipeline Inspector) ---
const pipelineBtn = document.getElementById('pipeline-btn');
const pipelineModal = document.getElementById('pipeline-modal');
const closePipelineModalBtn = document.getElementById('close-pipeline-modal');
const pipelineNavDot = document.getElementById('pipeline-nav-dot');
const pipelineTotalTime = document.getElementById('pipeline-total-time');
const pipelineFrame = document.getElementById('pipeline-frame');

let activePipelineTrace = null;
let pipelineFrameReady = false;
let pipelineSimTimers = [];

function postTraceToFrame() {
    if (!pipelineFrame || !pipelineFrameReady || !activePipelineTrace) return;
    try {
        pipelineFrame.contentWindow.postMessage(
            { type: 'shiro:trace', trace: activePipelineTrace },
            window.location.origin
        );
    } catch (e) {
        console.warn('Gagal mengirim trace ke editor:', e);
    }
}

if (pipelineFrame) {
    pipelineFrame.addEventListener('load', () => {
        pipelineFrameReady = true;
        postTraceToFrame();
    });
}

function clearPipelineSimulation() {
    pipelineSimTimers.forEach(t => clearTimeout(t));
    pipelineSimTimers = [];
}

function startPipelineAnimation(userInputText) {
    clearPipelineSimulation();
    
    // Palet warna node kalem dan bebas warna ungu terang
    activePipelineTrace = {
        total_duration_ms: 0,
        nodes: [
            { id: "node_input", name: "Input Ingestion", type: "trigger", icon: "ph-chat-circle-dots", color: "#6488a8", status: "running", duration_ms: 0, summary: "Menerima input chat...", data_in: { message: userInputText }, data_out: {} },
            { id: "node_emotion", name: "Emotion & Tone Classifier", type: "analyzer", icon: "ph-heartbeat", color: "#b87366", status: "idle", duration_ms: 0, summary: "Menunggu...", data_in: {}, data_out: {} },
            { id: "node_memory", name: "Cognitive Memory & RDF Retrieval", type: "database", icon: "ph-brain", color: "#788896", status: "idle", duration_ms: 0, summary: "Menunggu...", data_in: {}, data_out: {} },
            { id: "node_prompt", name: "Dynamic Prompt Synthesizer", type: "transform", icon: "ph-brackets-curly", color: "#569499", status: "idle", duration_ms: 0, summary: "Menunggu...", data_in: {}, data_out: {} },
            { id: "node_llm", name: "Neural Inference Engine", type: "ai_model", icon: "ph-cpu", color: "#c8913b", status: "idle", duration_ms: 0, summary: "Menunggu...", data_in: {}, data_out: {} },
            { id: "node_filter", name: "Anti-Hallucination & CoT Filter", type: "filter", icon: "ph-shield-check", color: "#4d9e78", status: "idle", duration_ms: 0, summary: "Menunggu...", data_in: {}, data_out: {} },
            { id: "node_state", name: "State & Persistence Sync", type: "persistence", icon: "ph-database", color: "#6e7f91", status: "idle", duration_ms: 0, summary: "Menunggu...", data_in: {}, data_out: {} },
            { id: "node_output", name: "Response Delivery Stream", type: "output", icon: "ph-paper-plane-right", color: "#6488a8", status: "idle", duration_ms: 0, summary: "Menunggu...", data_in: {}, data_out: {} }
        ]
    };
    renderModalPipeline(activePipelineTrace);

    pipelineSimTimers.push(setTimeout(() => {
        if (!activePipelineTrace || !activePipelineTrace.nodes) return;
        activePipelineTrace.nodes[0].status = 'success';
        activePipelineTrace.nodes[0].duration_ms = 14;
        activePipelineTrace.nodes[0].summary = `${(userInputText || '').length} Karakter`;
        activePipelineTrace.nodes[1].status = 'running';
        activePipelineTrace.nodes[1].summary = 'Menganalisis emosi & tone...';
        renderModalPipeline(activePipelineTrace);
    }, 120));

    pipelineSimTimers.push(setTimeout(() => {
        if (!activePipelineTrace || !activePipelineTrace.nodes) return;
        activePipelineTrace.nodes[1].status = 'success';
        activePipelineTrace.nodes[1].duration_ms = 10;
        activePipelineTrace.nodes[1].summary = 'Tone terklasifikasi';
        activePipelineTrace.nodes[2].status = 'running';
        activePipelineTrace.nodes[2].summary = 'Mengambil memori...';
        renderModalPipeline(activePipelineTrace);
    }, 280));

    pipelineSimTimers.push(setTimeout(() => {
        if (!activePipelineTrace || !activePipelineTrace.nodes) return;
        activePipelineTrace.nodes[2].status = 'success';
        activePipelineTrace.nodes[2].duration_ms = 28;
        activePipelineTrace.nodes[2].summary = 'Memori dimuat';
        activePipelineTrace.nodes[3].status = 'running';
        activePipelineTrace.nodes[3].summary = 'Menyusun prompt...';
        renderModalPipeline(activePipelineTrace);
    }, 480));

    pipelineSimTimers.push(setTimeout(() => {
        if (!activePipelineTrace || !activePipelineTrace.nodes) return;
        activePipelineTrace.nodes[3].status = 'success';
        activePipelineTrace.nodes[3].duration_ms = 18;
        activePipelineTrace.nodes[3].summary = 'Prompt siap';
        activePipelineTrace.nodes[4].status = 'running';
        activePipelineTrace.nodes[4].summary = 'Inferensi model...';
        renderModalPipeline(activePipelineTrace);
    }, 700));
}

function openPipelineModal() {
    if (!pipelineModal) return;
    pipelineModal.classList.remove('hidden');
    if (pipelineFrame && !pipelineFrame.getAttribute('src')) {
        pipelineFrame.src = '/pipeline?embed=1';
    } else {
        postTraceToFrame();
    }
}

function closePipelineModal() {
    if (!pipelineModal) return;
    pipelineModal.classList.add('hidden');
}

async function fetchLatestPipelineTrace() {
    try {
        const res = await fetch('/api/pipeline/latest');
        if (res.ok) {
            const data = await res.json();
            activePipelineTrace = data;
            renderModalPipeline(data);
        }
    } catch (err) {
        console.error("Fetch pipeline error:", err);
    }
}

function renderModalPipeline(trace) {
    if (!trace) return;
    if (trace.total_duration_ms && pipelineTotalTime) {
        pipelineTotalTime.textContent = `${Math.round(trace.total_duration_ms)} ms`;
    }
    postTraceToFrame();
}

if (pipelineBtn) pipelineBtn.addEventListener('click', openPipelineModal);
if (closePipelineModalBtn) closePipelineModalBtn.addEventListener('click', closePipelineModal);
if (pipelineModal) {
    pipelineModal.addEventListener('click', (e) => {
        if (e.target === pipelineModal) closePipelineModal();
    });
}

// --- Image & Video Lightbox Modal Controller ---
const imageLightboxModal = document.getElementById('image-lightbox-modal');
const lightboxImg = document.getElementById('lightbox-img');
const lightboxVideo = document.getElementById('lightbox-video');
const lightboxTitle = document.getElementById('lightbox-title');
const lightboxOpenNewtab = document.getElementById('lightbox-open-newtab');
const lightboxDownloadBtn = document.getElementById('lightbox-download-btn');
const closeLightboxBtn = document.getElementById('close-lightbox-btn');

function openImageLightbox(src, title = 'Pratinjau Gambar') {
    if (!imageLightboxModal || !lightboxImg) return;
    if (lightboxVideo) {
        try { lightboxVideo.pause(); } catch (_) {}
        lightboxVideo.src = '';
        lightboxVideo.classList.add('hidden');
    }
    lightboxImg.classList.remove('hidden');
    lightboxImg.src = src;
    if (lightboxTitle) lightboxTitle.textContent = title;
    if (lightboxOpenNewtab) lightboxOpenNewtab.href = src;
    if (lightboxDownloadBtn) {
        lightboxDownloadBtn.href = src;
        lightboxDownloadBtn.download = `shiro_img_${Date.now()}.jpg`;
    }
    imageLightboxModal.classList.remove('hidden');
}

function openVideoLightbox(src, title = 'Pratinjau Video') {
    if (!imageLightboxModal || !lightboxVideo) return;
    if (lightboxImg) {
        lightboxImg.src = '';
        lightboxImg.classList.add('hidden');
    }
    lightboxVideo.classList.remove('hidden');
    lightboxVideo.src = src;
    if (lightboxTitle) lightboxTitle.textContent = title || t('video_preview');
    if (lightboxOpenNewtab) lightboxOpenNewtab.href = src;
    if (lightboxDownloadBtn) {
        lightboxDownloadBtn.href = src;
        lightboxDownloadBtn.download = title || `shiro_video_${Date.now()}.mp4`;
    }
    imageLightboxModal.classList.remove('hidden');
    try { lightboxVideo.play().catch(() => {}); } catch (_) {}
}

function closeImageLightbox() {
    if (!imageLightboxModal) return;
    imageLightboxModal.classList.add('hidden');
    if (lightboxImg) lightboxImg.src = '';
    if (lightboxVideo) {
        try { lightboxVideo.pause(); } catch (_) {}
        lightboxVideo.src = '';
        lightboxVideo.classList.add('hidden');
    }
}

function handleLightboxBackdropClick(e) {
    if (e.target === imageLightboxModal) {
        closeImageLightbox();
    }
}

if (closeLightboxBtn) closeLightboxBtn.addEventListener('click', closeImageLightbox);

// --- Document Viewer Modal Controller ---
const docViewerModal = document.getElementById('doc-viewer-modal');
const docModalFilename = document.getElementById('doc-modal-filename');
const docModalSub = document.getElementById('doc-modal-sub');
const docModalIconBadge = document.getElementById('doc-modal-icon-badge');
const docModalIcon = document.getElementById('doc-modal-icon');
const docModalDownloadLink = document.getElementById('doc-modal-download-link');
const docModalTabs = document.getElementById('doc-modal-tabs');
const tabBtnDocFrame = document.getElementById('tab-btn-doc-frame');
const tabBtnDocText = document.getElementById('tab-btn-doc-text');
const docModalIframe = document.getElementById('doc-modal-iframe');
const docModalTextWrapper = document.getElementById('doc-modal-text-wrapper');
const docModalTextDisplay = document.getElementById('doc-modal-text-display');
const closeDocModalBtn = document.getElementById('close-doc-modal');

let currentDocModalContent = "";
let currentDocViewMode = "frame";

async function openDocModal(filename, url, ext = "") {
    if (!docViewerModal) return;

    if (!ext) {
        ext = (filename.split('.').pop() || '').toLowerCase();
    }

    if (docModalFilename) docModalFilename.textContent = filename;
    if (docModalSub) docModalSub.textContent = `${currentLang === 'en' ? 'File Preview' : 'Pratinjau Berkas'} (${ext.toUpperCase()})`;
    
    const fileUrl = url || `/api/files/${encodeURIComponent(filename)}`;
    if (docModalDownloadLink) {
        docModalDownloadLink.href = fileUrl;
    }

    const isCodeExt = CODE_EXTENSIONS_SET.has(ext);

    if (docModalIcon) {
        if (ext === 'pdf') {
            docModalIcon.className = 'ph ph-file-pdf';
        } else if (['doc', 'docx'].includes(ext)) {
            docModalIcon.className = 'ph ph-file-doc';
        } else if (['csv', 'tsv'].includes(ext)) {
            docModalIcon.className = 'ph ph-file-csv';
        } else if (isCodeExt) {
            docModalIcon.className = 'ph ph-file-code';
        } else {
            docModalIcon.className = 'ph ph-file-text';
        }
    }

    const isPdf = ext === 'pdf';

    if (docModalIframe) {
        if (isPdf) {
            docModalIframe.src = fileUrl;
            docModalIframe.classList.remove('hidden');
        } else {
            docModalIframe.src = '';
            docModalIframe.classList.add('hidden');
        }
    }

    if (isPdf) {
        if (docModalTabs) docModalTabs.style.display = 'flex';
        switchDocViewMode('frame');
    } else {
        if (docModalTabs) docModalTabs.style.display = 'none';
        switchDocViewMode('text');
    }

    const renderDocTextContent = (textContent) => {
        if (!docModalTextDisplay) return;
        docModalTextDisplay.removeAttribute('data-highlighted');
        docModalTextDisplay.className = 'doc-modal-pre';
        docModalTextDisplay.textContent = textContent;
        if (isCodeExt && typeof hljs !== 'undefined') {
            try {
                hljs.highlightElement(docModalTextDisplay);
            } catch (_) {}
        }
    };

    if (docModalTextDisplay) {
        docModalTextDisplay.textContent = currentLang === 'en' ? "Reading file content..." : "Sedang membaca isi berkas...";
    }

    if (attachedDocument && attachedDocument.filename === filename && attachedDocument.text) {
        currentDocModalContent = attachedDocument.text;
        renderDocTextContent(currentDocModalContent);
        if (docModalSub) {
            docModalSub.textContent = `${ext.toUpperCase()} · ${currentDocModalContent.length.toLocaleString()} ${currentLang === 'en' ? 'chars · Attached' : 'karakter · Teks Terlampir'}`;
        }
        docViewerModal.classList.remove('hidden');
        return;
    }
    
    try {
        const res = await fetch(`/api/document/preview?filename=${encodeURIComponent(filename)}`);
        if (res.ok) {
            const data = await res.json();
            currentDocModalContent = data.text || (currentLang === 'en' ? "// Empty file or no extractable text." : "// Dokumen kosong atau tidak memiliki teks yang dapat diekstrak.");
            renderDocTextContent(currentDocModalContent);
            if (docModalSub) {
                const chars = data.char_count || currentDocModalContent.length;
                docModalSub.textContent = `${ext.toUpperCase()} · ${chars.toLocaleString()} ${currentLang === 'en' ? 'chars' : 'karakter'} · ${data.page_count ? data.page_count + (currentLang === 'en' ? ' pages' : ' halaman') : (currentLang === 'en' ? 'Parsed text' : 'Teks terurai')}`;
            }
        } else {
            if (docModalTextDisplay) {
                docModalTextDisplay.textContent = currentLang === 'en'
                    ? `File '${filename}' is ready to download or open.\nClick 'Open original' to view the full file.`
                    : `Dokumen '${filename}' siap diunduh atau dibuka langsung.\nKlik 'Buka asli' untuk membuka berkas lengkap.`;
            }
        }
    } catch (err) {
        if (docModalTextDisplay) {
            docModalTextDisplay.textContent = `${currentLang === 'en' ? 'Failed to load text' : 'Gagal memuat teks'}: ${err.message || 'Error'}`;
        }
    }

    docViewerModal.classList.remove('hidden');
}

function closeDocModal() {
    if (!docViewerModal) return;
    docViewerModal.classList.add('hidden');
    if (docModalIframe) docModalIframe.src = '';
    currentDocModalContent = "";
}

function handleDocModalBackdropClick(e) {
    if (e.target === docViewerModal) {
        closeDocModal();
    }
}

function switchDocViewMode(mode) {
    currentDocViewMode = mode;
    if (tabBtnDocFrame) tabBtnDocFrame.classList.toggle('active', mode === 'frame');
    if (tabBtnDocText) tabBtnDocText.classList.toggle('active', mode === 'text');

    if (mode === 'frame') {
        if (docModalIframe) docModalIframe.classList.remove('hidden');
        if (docModalTextWrapper) docModalTextWrapper.classList.add('hidden');
    } else {
        if (docModalIframe) docModalIframe.classList.add('hidden');
        if (docModalTextWrapper) docModalTextWrapper.classList.remove('hidden');
    }
}

async function copyDocModalContent() {
    if (!currentDocModalContent) return;
    try {
        await navigator.clipboard.writeText(currentDocModalContent);
        const copyBtn = document.getElementById('doc-modal-copy-btn');
        if (copyBtn) {
            const oldHtml = copyBtn.innerHTML;
            copyBtn.innerHTML = `<i class="ph ph-check"></i> ${t('copied_toast')}`;
            setTimeout(() => { copyBtn.innerHTML = oldHtml; }, 2000);
        }
    } catch (err) {
        console.error("Gagal menyalin teks:", err);
    }
}

if (closeDocModalBtn) closeDocModalBtn.addEventListener('click', closeDocModal);

// Global Keyboard Shortcuts
window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const confirmModal = document.getElementById('confirm-modal');
        if (confirmModal && !confirmModal.classList.contains('hidden')) {
            resolveConfirmDialog(false);
            return;
        }
        const shareModal = document.getElementById('share-modal');
        if (shareModal && !shareModal.classList.contains('hidden')) {
            closeShareModal();
            return;
        }
        const chatFilesDrawer = document.getElementById('chat-files-drawer');
        if (chatFilesDrawer && !chatFilesDrawer.classList.contains('hidden')) {
            closeChatFilesDrawer();
            return;
        }
        if (imageLightboxModal && !imageLightboxModal.classList.contains('hidden')) {
            closeImageLightbox();
        } else if (docViewerModal && !docViewerModal.classList.contains('hidden')) {
            closeDocModal();
        } else if (pipelineModal && !pipelineModal.classList.contains('hidden')) {
            closePipelineModal();
        } else if (settingsModal && !settingsModal.classList.contains('hidden')) {
            closeSettings();
        } else if (document.getElementById('rename-modal') && !document.getElementById('rename-modal').classList.contains('hidden')) {
            closeRenameModal();
        } else if (document.getElementById('chat-actions-menu') && !document.getElementById('chat-actions-menu').classList.contains('hidden')) {
            toggleChatActionsMenu(false);
        } else if (pinnedDrawer && !pinnedDrawer.classList.contains('hidden')) {
            togglePinnedDrawer(false);
        }
    }
});

if (imagePreviewThumb) {
    imagePreviewThumb.style.cursor = 'pointer';
    imagePreviewThumb.title = 'Klik untuk melihat pratinjau gambar';
    imagePreviewThumb.addEventListener('click', () => {
        if (attachedImage && attachedImage.dataUrl) {
            openImageLightbox(attachedImage.dataUrl, attachedImage.name || 'Pratinjau Lampiran Gambar');
        }
    });
}

const docPreviewCardEl = document.querySelector('.doc-preview-card');
if (docPreviewCardEl) {
    docPreviewCardEl.style.cursor = 'pointer';
    docPreviewCardEl.title = 'Klik untuk melihat pratinjau dokumen';
    docPreviewCardEl.addEventListener('click', (e) => {
        if (e.target.closest('#remove-doc-btn')) return;
        if (attachedDocument) {
            openDocModal(attachedDocument.filename, attachedDocument.url || '', attachedDocument.file_type || '');
        }
    });
}

// Init
document.addEventListener('DOMContentLoaded', async () => {
    try {
        applyI18nToDOM();
    } catch (e) {
        console.error('i18n error:', e);
    }
    try {
        initSidebarState();
    } catch (e) {
        console.error('sidebar error:', e);
    }
    try {
        initSidebarResizer();
    } catch (e) {
        console.error('sidebar resizer error:', e);
    }
    try {
        initModalTabsScroll();
    } catch (e) {
        console.error('modal tabs scroll error:', e);
    }
    try {
        initLyraTierPicker();
    } catch (e) {
        console.error('lyra tier picker error:', e);
    }

    // 1. Muat profil, privasi, dan model terlebih dahulu agar avatar & nama sudah siap saat chat di-render
    try {
        await Promise.allSettled([
            loadProfiles(),
            loadPrivacySettings(),
            loadModels(),
            loadAgentSettings()
        ]);
    } catch (e) {
        console.error('Profiles/models error:', e);
    }

    // 2. Deteksi URL langsung ala Claude: /chat/<session_id> atau /share/<session_id>
    const pathParts = window.location.pathname.split('/');
    let targetSessionId = null;
    if ((pathParts[1] === 'chat' || pathParts[1] === 'share') && pathParts[2]) {
        targetSessionId = pathParts[2].trim();
    }

    // 3. Muat sesi percakapan & pesan (Default start di mode No Project ala Antigravity)
    try {
        if (targetSessionId) {
            await loadSessions({ syncActive: false, renderMessages: false });
            try {
                await switchSession(targetSessionId, true);
            } catch (err) {
                console.warn('Direct session switch fallback:', err);
                await loadChatHistory();
            }
        } else {
            await loadProjectsTreeSessions();
            await createNewSession(STANDALONE_PROJECT_ID);
            if (typeof syncProjectContextBadges === 'function') syncProjectContextBadges();
            if (typeof loadSshState === 'function') loadSshState();
        }
    } catch (e) {
        console.error('Session/Chat history init error:', e);
        try { await loadChatHistory(); } catch (_) {}
    }

    // 4. Retry pengaman jika server baru restart dan daftar sesi sempat belum termuat
    if (!currentSessionsData || currentSessionsData.length === 0) {
        setTimeout(async () => {
            if (!currentSessionsData || currentSessionsData.length === 0) {
                console.log('[Init] Retrying loadSessions after slight delay...');
                await loadSessions({ syncActive: false, renderMessages: false });
            }
        }, 1200);
    }

    window.addEventListener('popstate', () => {
        const parts = window.location.pathname.split('/');
        if ((parts[1] === 'chat' || parts[1] === 'share') && parts[2]) {
            if (parts[2] !== activeSessionId) {
                switchSession(parts[2], true);
            }
        }
    });

    if (userInput) {
        userInput.focus();
    }
});

// --- Pengaturan Tema ---
(function initThemeUi() {
    const ST = window.ShiroTheme;
    const grid = document.getElementById('theme-grid');
    if (!ST || !grid) return;

    const inputs = {
        bg: document.getElementById('theme-bg'),
        fg: document.getElementById('theme-fg'),
        accent: document.getElementById('theme-accent')
    };
    const contrastEl = document.getElementById('theme-contrast');
    const swatches = {};

    function makeSwatch(id, name) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'theme-swatch';
        btn.dataset.id = id;
        btn.innerHTML = '<span class="theme-swatch-name"></span><span class="theme-swatch-bars"><span></span><span></span><span class="accent"></span></span>';
        btn.querySelector('.theme-swatch-name').textContent = name;
        btn.addEventListener('click', () => {
            const cur = ST.get();
            ST.set({ preset: id, custom: cur.custom });
            refresh();
        });
        grid.appendChild(btn);
        swatches[id] = btn;
    }

    function paintSwatch(id, c) {
        const b = swatches[id];
        b.style.setProperty('--sw-bg', c.bg);
        b.style.setProperty('--sw-fg', c.fg);
        b.style.setProperty('--sw-accent', c.accent);
    }

    ST.presets.forEach((p) => makeSwatch(p.id, p.name));
    makeSwatch('custom', 'Kustom');

    function refresh() {
        const theme = ST.get();
        ST.presets.forEach((p) => paintSwatch(p.id, p));
        paintSwatch('custom', theme.custom);
        Object.keys(swatches).forEach((id) => swatches[id].classList.toggle('active', id === theme.preset));

        const c = ST.resolve(theme);
        ['bg', 'fg', 'accent'].forEach((k) => {
            inputs[k].value = c[k];
            document.getElementById('theme-' + k + '-hex').textContent = c[k].toUpperCase();
        });

        const ratio = ST.contrast(c.bg, c.fg);
        const low = ratio < 4.5;
        contrastEl.classList.toggle('low', low);
        contrastEl.textContent = low
            ? 'Kontras teks rendah (' + ratio.toFixed(1) + ':1). Teks mungkin sulit dibaca.'
            : 'Kontras teks ' + (ratio >= 7 ? 'sangat baik' : 'baik') + ' (' + ratio.toFixed(1) + ':1).';

        applyMermaidTheme();
    }

    Object.keys(inputs).forEach((k) => {
        inputs[k].addEventListener('input', () => {
            ST.set({
                preset: 'custom',
                custom: { bg: inputs.bg.value, fg: inputs.fg.value, accent: inputs.accent.value }
            });
            refresh();
        });
    });

    document.getElementById('theme-reset').addEventListener('click', () => {
        ST.set(ST.defaults());
        refresh();
        showToast('Tema dikembalikan ke default');
    });

    refresh();
})();


// ============================================================================
// Antigravity Local PC Agent Controls & Live Plan Card
// ============================================================================

async function loadAgentSettings() {
    try {
        const res = await fetch('/api/agent/settings');
        if (!res.ok) return;
        const data = await res.json();

        const banner = document.getElementById('agent-env-banner');
        const bannerText = document.getElementById('agent-env-status-text');
        if (banner && bannerText) {
            if (data.is_local_pc) {
                banner.classList.remove('is-colab');
                const adminTxt = data.is_os_admin ? 'Administrator (Elevated)' : 'Standard User (UAC On-Demand)';
                bannerText.textContent = `Desktop Runtime (${data.os_name || 'Windows'}) • ${adminTxt} • Status: ${data.effective_enabled ? 'ACTIVE' : 'DISABLED'}`;
            } else {
                banner.classList.add('is-colab');
                bannerText.textContent = 'Remote cloud sandbox detected: local disk execution tools are sandboxed.';
            }
        }

        const enabledEl = document.getElementById('agent-enabled-toggle');
        const modeEl = document.getElementById('agent-approval-mode');
        const adminEl = document.getElementById('agent-allow-admin-toggle');
        const wsEl = document.getElementById('agent-workspace-input');
        const stepsEl = document.getElementById('agent-max-steps-input');

        if (enabledEl) enabledEl.checked = Boolean(data.enabled);
        if (modeEl && data.approval_mode) modeEl.value = data.approval_mode;
        if (adminEl) adminEl.checked = Boolean(data.allow_admin);
        if (wsEl) wsEl.value = data.workspace_root || '';
        if (stepsEl && data.max_steps) stepsEl.value = data.max_steps;
        if (typeof syncQuickSecurityPillUI === 'function') {
            syncQuickSecurityPillUI(data.approval_mode || 'ask');
        }
    } catch (e) {
        console.error('Error loading Local Agent settings:', e);
    }
}

async function saveAgentSettings() {
    const enabledEl = document.getElementById('agent-enabled-toggle');
    const modeEl = document.getElementById('agent-approval-mode');
    const adminEl = document.getElementById('agent-allow-admin-toggle');
    const wsEl = document.getElementById('agent-workspace-input');
    const stepsEl = document.getElementById('agent-max-steps-input');

    const payload = {
        enabled: enabledEl ? enabledEl.checked : true,
        approval_mode: modeEl ? modeEl.value : 'ask',
        allow_admin: adminEl ? adminEl.checked : false,
        workspace_root: wsEl ? wsEl.value.trim() : '',
        max_steps: stepsEl ? parseInt(stepsEl.value || '30', 10) : 30
    };

    try {
        const res = await fetch('/api/agent/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (res.ok && data.success) {
            showToast('Pengaturan Agent PC Lokal berhasil disimpan');
            loadAgentSettings();
        } else {
            showToast('Gagal menyimpan pengaturan Agent: ' + (data.error || 'Error'));
        }
    } catch (e) {
        showToast('Error menyimpan pengaturan Agent: ' + e.message);
    }
}

function toggleAgentStepLogsDrawer(taskId) {
    const card = document.getElementById(`ag-card-${taskId}`);
    if (!card) return;
    const drawer = card.querySelector('.ag-step-logs-drawer');
    const btn = card.querySelector('.ag-live-step-hist-btn');
    if (!drawer) return;
    const open = drawer.classList.toggle('hidden');
    if (btn) btn.classList.toggle('is-open', !open);
}

function createOrUpdateAgentWorkspaceCard(taskId, plan, stepEvent = null, approvalEvent = null, overrideStatus = null) {
    if (!taskId || !chatMessages) return null;
    const cardId = `ag-card-${taskId}`;
    let card = document.getElementById(cardId);

    if (!card) {
        card = document.createElement('div');
        card.id = cardId;
        card.className = 'antigravity-plan-card';
        card.dataset.startedAt = String(Date.now());
        card.innerHTML = `
            <div class="ag-worked-toggle-bar" onclick="toggleAgentCardCollapse(this)" title="Show / hide execution progress">
                <span class="ag-worked-label">
                    <i class="ph ph-spinner"></i>
                    <span class="ag-worked-text">Working... 0s</span>
                </span>
                <div style="display:flex;align-items:center;gap:8px;">
                    <span class="ag-plan-badge">Merencanakan</span>
                    <i class="ph ph-caret-right ag-worked-caret"></i>
                </div>
            </div>
            <div class="ag-card-body">
                <div class="ag-plan-header">
                    <div class="ag-plan-title">
                        <i class="ph ph-terminal-window"></i>
                        <span class="ag-goal-text">Menyusun rencana...</span>
                    </div>
                </div>
                <ul class="ag-step-list hidden"></ul>
                <div class="ag-live-step-ticker hidden">
                    <div class="ag-live-step-main">
                        <span class="ag-live-step-status"><span class="ag-spinner-ring" aria-hidden="true"></span></span>
                        <span class="ag-live-step-label">Langkah 1</span>
                        <span class="ag-live-step-arg"></span>
                    </div>
                    <button type="button" class="ag-live-step-hist-btn" onclick="toggleAgentStepLogsDrawer('${escapeHtml(taskId)}')" title="Lihat detail langkah">Riwayat (0)</button>
                </div>
                <div class="ag-step-logs-drawer hidden">
                    <div class="ag-step-logs"></div>
                </div>
                <div class="ag-approval-slot"></div>
            </div>
        `;
        chatMessages.appendChild(card);

        const startedAt = Number(card.dataset.startedAt);
        const timerId = setInterval(() => {
            if (!document.body.contains(card) || card.dataset.finished === '1') {
                clearInterval(timerId);
                return;
            }
            const wt = card.querySelector('.ag-worked-text');
            if (wt) {
                const sec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
                const mins = Math.floor(sec / 60);
                const label = mins > 0 ? `${mins}m ${sec % 60}s` : `${sec}s`;
                wt.textContent = (currentLang === 'id' ? `Memproses... ${label}` : `Working... ${label}`);
            }
        }, 1000);
        card._workedTimerId = timerId;
    }

    const goalEl = card.querySelector('.ag-goal-text');
    const badgeEl = card.querySelector('.ag-plan-badge');
    const listEl = card.querySelector('.ag-step-list');
    const tickerEl = card.querySelector('.ag-live-step-ticker');
    const logsEl = card.querySelector('.ag-step-logs');
    const approvalSlot = card.querySelector('.ag-approval-slot');

    if (plan && goalEl) {
        goalEl.textContent = plan.goal || 'Tugas Otonom PC Lokal';
    }

    let badgeStatus = overrideStatus || (approvalEvent ? 'awaiting_approval' : 'running');
    const badgeLabels = {
        planning: currentLang === 'en' ? 'Planning' : 'Merencanakan',
        running: currentLang === 'en' ? 'Running' : 'Menjalankan',
        awaiting_approval: currentLang === 'en' ? 'Awaiting Approval' : 'Menunggu Persetujuan',
        completed: currentLang === 'en' ? 'Completed' : 'Selesai',
        failed: currentLang === 'en' ? 'Failed' : 'Gagal',
        rejected: currentLang === 'en' ? 'Cancelled' : 'Dibatalkan'
    };
    if (badgeEl) {
        badgeEl.className = `ag-plan-badge status-${badgeStatus}`;
        badgeEl.textContent = badgeLabels[badgeStatus] || badgeLabels.running;
    }

    if (badgeStatus === 'completed' || badgeStatus === 'failed' || badgeStatus === 'rejected') {
        card.dataset.finished = '1';
        if (card._workedTimerId) {
            clearInterval(card._workedTimerId);
            card._workedTimerId = null;
        }
        const elapsedSec = Math.max(1, Math.round((Date.now() - Number(card.dataset.startedAt || Date.now())) / 1000));
        const mins = Math.floor(elapsedSec / 60);
        const dur = mins > 0 ? `${mins}m ${elapsedSec % 60}s` : `${elapsedSec}s`;
        const wt = card.querySelector('.ag-worked-text');
        const wi = card.querySelector('.ag-worked-label i');
        if (wt) {
            wt.textContent = badgeStatus === 'completed'
                ? (currentLang === 'id' ? `Selesai dalam ${dur}` : `Worked for ${dur}`)
                : (currentLang === 'id' ? `Berhenti setelah ${dur}` : `Stopped after ${dur}`);
        }
        if (wi) {
            wi.className = badgeStatus === 'completed' ? 'ph ph-check-circle' : 'ph ph-x-circle';
        }
        const tickerStatus = card.querySelector('.ag-live-step-status');
        if (tickerStatus) {
            tickerStatus.innerHTML = badgeStatus === 'completed'
                ? '<i class="ph ph-check-circle"></i>'
                : '<i class="ph ph-x-circle"></i>';
        }
        if (badgeStatus === 'completed' && !card.dataset.userToggled) {
            card.classList.add('is-collapsed');
        }
    } else if (approvalEvent) {
        card.classList.remove('is-collapsed');
    }

    if (listEl) {
        const showExplicitSteps = Boolean(plan && plan.is_explicit && Array.isArray(plan.steps) && plan.steps.length);
        listEl.classList.toggle('hidden', !showExplicitSteps);
        if (showExplicitSteps) {
            listEl.innerHTML = plan.steps.map((rawSt, idx) => {
                const st = typeof rawSt === 'string' ? { title: rawSt, status: 'pending', risk: 'exec' } : (rawSt || {});
                const stStatus = st.status || 'pending';
                let icon = 'ph-circle';
                if (stStatus === 'done') icon = 'ph-check-circle';
                else if (stStatus === 'in_progress') icon = 'ph-spinner';
                else if (stStatus === 'awaiting_approval') icon = 'ph-shield-warning';
                else if (stStatus === 'failed') icon = 'ph-x-circle';
                else if (stStatus === 'skipped') icon = 'ph-minus-circle';

                const risk = st.risk || 'exec';
                const riskLabel = risk === 'admin' ? 'ADMIN / UAC' : risk;
                const titleTxt = st.title || st.name || st.step || `Step ${idx + 1}`;
                return `
                    <li class="ag-step-item step-${escapeHtml(stStatus)}">
                        <i class="ph ${icon}"></i>
                        <span>${idx + 1}. ${escapeHtml(titleTxt)}</span>
                        <span class="ag-risk-badge risk-${escapeHtml(risk)}">${escapeHtml(riskLabel)}</span>
                    </li>
                `;
            }).join('');
        }
    }

    if (stepEvent && logsEl) {
        const argsObj = stepEvent.args || {};
        const shortTarget = String(argsObj.path || argsObj.command || argsObj.pattern || argsObj.query || argsObj.url || argsObj.target || '').replace(/\s+/g, ' ').trim();
        const prefixWord = currentLang === 'en' ? 'Step' : 'Langkah';
        const stepCountNum = Number(stepEvent.step_index || 1);

        if (tickerEl) {
            tickerEl.classList.remove('hidden');
            const labelEl = tickerEl.querySelector('.ag-live-step-label');
            const argEl = tickerEl.querySelector('.ag-live-step-arg');
            const stEl = tickerEl.querySelector('.ag-live-step-status');
            const histBtn = tickerEl.querySelector('.ag-live-step-hist-btn');
            if (labelEl) labelEl.textContent = `${prefixWord} ${stepCountNum}: ${stepEvent.tool}`;
            if (argEl) argEl.textContent = shortTarget ? shortTarget.slice(0, 64) : '';
            if (stEl) {
                stEl.innerHTML = stepEvent.status === 'error'
                    ? '<i class="ph ph-x-circle"></i>'
                    : '<span class="ag-spinner-ring" aria-hidden="true"></span>';
            }
            if (histBtn) {
                const histWord = currentLang === 'en' ? 'History' : 'Riwayat';
                histBtn.textContent = `${histWord} (${stepCountNum})`;
            }
        }

        const entry = document.createElement('div');
        entry.className = 'ag-log-entry';
        const argsStr = stepEvent.args ? JSON.stringify(stepEvent.args, null, 2) : '{}';
        const outStr = stepEvent.output || stepEvent.summary || '';
        const riskTag = stepEvent.risk === 'admin' ? ' [ADMIN / UAC]' : '';
        entry.innerHTML = `
            <details>
                <summary>${escapeHtml(stepEvent.status === 'done' ? '✓' : '✗')} ${prefixWord} ${stepCountNum}: ${escapeHtml(stepEvent.tool)}${riskTag}</summary>
                <pre>Args: ${escapeHtml(argsStr)}\n\nHasil:\n${escapeHtml(outStr)}</pre>
            </details>
        `;
        logsEl.appendChild(entry);
    }

    if (approvalSlot) {
        if (approvalEvent) {
            const isCritical = Boolean(approvalEvent.critical || approvalEvent.risk === 'critical');
            const isAdmin = approvalEvent.risk === 'admin';
            const argsPretty = JSON.stringify(approvalEvent.args || {}, null, 2);
            const badgeHtml = isCritical
                ? '<span class="ag-risk-badge risk-critical">CRITICAL ACCESS</span>'
                : (isAdmin
                    ? '<span class="ag-risk-badge risk-admin">ADMIN / UAC</span>'
                    : `<span class="ag-risk-badge risk-${escapeHtml(approvalEvent.risk || 'exec')}">${escapeHtml(approvalEvent.risk || 'exec')}</span>`);
            const approveAllLabel = isAdmin ? 'Izinkan Admin (Sesi Ini)' : 'Setujui Semua (Sesi Ini)';
            const approveAllDecision = isAdmin ? 'approve_admin' : 'approve_all';
            const whatText = approvalEvent.what || approvalEvent.reason || approvalEvent.tool;
            const whyText = approvalEvent.why || 'Tindakan ini dapat memengaruhi file, konfigurasi, atau sistem Anda.';

            approvalSlot.innerHTML = `
                <div class="ag-approval-box ${isCritical ? 'is-critical' : (isAdmin ? 'is-admin' : '')}">
                    <div class="ag-approval-head">
                        <span><i class="ph ph-shield-warning"></i> ${isCritical ? 'Persetujuan Akses Kritikal' : 'Konfirmasi Diperlukan'}: <code>${escapeHtml(approvalEvent.tool)}</code></span>
                        ${badgeHtml}
                    </div>
                    <div class="ag-approval-detail-row"><strong>Apa:</strong> ${escapeHtml(whatText)}</div>
                    <div class="ag-approval-detail-row"><strong>Kenapa perlu persetujuan:</strong> ${escapeHtml(whyText)}</div>
                    <pre class="ag-approval-preview">${escapeHtml(argsPretty)}</pre>
                    <div class="ag-approval-actions">
                        <button type="button" class="btn-secondary btn-sm ag-deny-default-btn" onclick="approveAgentTask('${escapeHtml(taskId)}', 'reject', this)">
                            <i class="ph ph-x"></i> Deny / Tolak
                        </button>
                        <button type="button" class="btn-primary btn-sm" onclick="approveAgentTask('${escapeHtml(taskId)}', 'approve', this)">
                            <i class="ph ph-check"></i> Approve / Setujui
                        </button>
                        ${isCritical ? '' : `<button type="button" class="btn-secondary btn-sm" onclick="approveAgentTask('${escapeHtml(taskId)}', '${approveAllDecision}', this)"><i class="ph ph-checks"></i> ${approveAllLabel}</button>`}
                    </div>
                </div>
            `;
            // Phase 2.3: Default focus is Deny
            const denyBtn = approvalSlot.querySelector('.ag-deny-default-btn');
            if (denyBtn) setTimeout(() => { try { denyBtn.focus(); } catch (_) {} }, 20);
        } else if (overrideStatus === 'completed' || overrideStatus === 'rejected') {
            approvalSlot.innerHTML = '';
        }
    }

    scrollToBottom(false);
    return card;
}

async function approveAgentTask(taskId, decision, triggerBtn) {
    if (!taskId || !decision) return;
    const card = document.getElementById(`ag-card-${taskId}`);
    if (card) {
        card.querySelectorAll('.ag-approval-actions button').forEach((btn) => {
            btn.disabled = true;
        });
        const slot = card.querySelector('.ag-approval-slot');
        if (slot) {
            slot.innerHTML = `<div style="font-size:0.83rem;opacity:0.85;margin-top:8px;"><i class="ph ph-spinner"></i> Memproses keputusan (${escapeHtml(decision)})...</div>`;
        }
    } else if (triggerBtn) {
        triggerBtn.disabled = true;
    }

    showTyping(true, 'Melanjutkan eksekusi Agen PC...');
    status.textContent = 'Melanjutkan eksekusi Agen PC...';

    try {
        const res = await fetch('/api/agent/approve', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'text/event-stream, application/json'
            },
            body: JSON.stringify({ task_id: taskId, decision: decision, stream: true })
        });

        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('text/event-stream')) {
            const data = await res.json();
            showTyping(false);
            if (data.status === 'awaiting_approval' && data.pending_action) {
                createOrUpdateAgentWorkspaceCard(taskId, data.plan, null, data.pending_action);
                status.textContent = 'Menunggu persetujuan Anda...';
            } else {
                createOrUpdateAgentWorkspaceCard(taskId, data.plan, null, null, data.status || 'completed');
                if (data.reply) {
                    addMessage('assistant', data.reply, null, null, null, null, null, data.agent_action || null, data.assistant_message_id || null, false);
                }
                status.textContent = t('status_ready');
            }
            return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let finalReply = '';
        let finalData = null;
        let finalAction = null;
        let liveAttachments = [];
        let nextApproval = false;

        const processApproveLine = (line) => {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) return;
            const jsonStr = trimmed.slice(5).trim();
            if (!jsonStr) return;
            try {
                const ev = JSON.parse(jsonStr);
                if (ev.type === 'status') {
                    status.textContent = ev.status || '';
                    updateTypingStatus(ev.status || '');
                } else if (ev.type === 'browser_cmd') {
                    if (typeof executeEmbeddedBrowserCommand === 'function') {
                        executeEmbeddedBrowserCommand(ev.cmd_id, ev.action, ev.args);
                    }
                } else if (ev.type === 'bg_task_update') {
                    if (typeof renderBackgroundTasksList === 'function') renderBackgroundTasksList(ev.tasks || []);
                } else if (ev.type === 'files_changed') {
                    if (typeof renderChangedFilesBar === 'function') renderChangedFilesBar(ev);
                } else if (ev.type === 'checkpoint_saved') {
                    if (typeof applyCheckpointBannerState === 'function') applyCheckpointBannerState(ev.checkpoint);
                } else if (ev.type === 'project_created') {
                    if (typeof loadProjectsList === 'function') loadProjectsList();
                    if (typeof refreshWorkspaceTree === 'function') refreshWorkspaceTree();
                } else if (ev.type === 'plan_ready') {
                    if (typeof renderPlanVerificationCard === 'function') renderPlanVerificationCard(ev.plan_ready);
                } else if (ev.type === 'agent_plan') {
                    createOrUpdateAgentWorkspaceCard(taskId, ev.plan, null, null);
                } else if (ev.type === 'agent_trace_step' && ev.step?.title) {
                    const detailTxt = ev.step.detail ? ` — ${ev.step.detail}` : '';
                    status.textContent = `${ev.step.title}${detailTxt}`.slice(0, 90);
                    updateTypingStatus(status.textContent);
                } else if (ev.type === 'agent_step') {
                    createOrUpdateAgentWorkspaceCard(taskId, ev.plan, ev, null);
                    status.textContent = `Langkah ${ev.step_index || ''}: ${ev.tool || ''} (${ev.status || 'done'})`;
                    updateTypingStatus(status.textContent);
                } else if (ev.type === 'approval_required') {
                    nextApproval = true;
                    createOrUpdateAgentWorkspaceCard(taskId, ev.plan, null, ev.pending_action);
                    status.textContent = 'Menunggu persetujuan Anda...';
                } else if (ev.type === 'agent_action') {
                    finalAction = ev.agent_action;
                } else if (ev.type === 'task_interrupted') {
                    if (ev.can_continue && typeof showContinueTaskBanner === 'function') {
                        showContinueTaskBanner(ev.reason || 'Tugas terhenti. Klik Continue Task untuk melanjutkan.');
                    }
                } else if (ev.type === 'chat_attachments') {
                    if (Array.isArray(ev.attachments) && ev.attachments.length) {
                        for (const att of ev.attachments) {
                            if (att && !liveAttachments.some(a => a.id === att.id)) liveAttachments.push(att);
                        }
                    }
                } else if (ev.type === 'thought') {
                    status.textContent = 'Menganalisis langkah berikutnya...';
                } else if (ev.type === 'token') {
                    finalReply += ev.token || '';
                } else if (ev.type === 'error') {
                    showToast('Error Agent: ' + (ev.error || 'Unknown'));
                } else if (ev.type === 'done') {
                    finalData = ev;
                    if (ev.reply) finalReply = ev.reply;
                    if (ev.agent_action) finalAction = ev.agent_action;
                    if (Array.isArray(ev.attachments) && ev.attachments.length) {
                        for (const att of ev.attachments) {
                            if (att && !liveAttachments.some(a => a.id === att.id)) liveAttachments.push(att);
                        }
                    }
                    if (ev.can_continue && typeof showContinueTaskBanner === 'function') {
                        showContinueTaskBanner('Klik Continue Task untuk melanjutkan tugas yang tertunda.');
                    } else if (ev.status === 'completed' && !ev.can_continue && typeof dismissContinueTaskBanner === 'function') {
                        dismissContinueTaskBanner();
                    }
                }
            } catch (_) {}
        };

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop();
            for (const line of lines) processApproveLine(line);
        }
        if (buffer && buffer.trim()) {
            for (const tailLine of buffer.split('\n')) processApproveLine(tailLine);
        }

        showTyping(false);
        if (nextApproval && !finalData) {
            scrollToBottom(true);
            return;
        }

        if (card) {
            const slot = card.querySelector('.ag-approval-slot');
            if (slot) slot.innerHTML = '';
        }
        if (finalData) {
            createOrUpdateAgentWorkspaceCard(taskId, finalData.plan, null, null, finalData.status || 'completed');
        } else {
            createOrUpdateAgentWorkspaceCard(taskId, null, null, null, 'completed');
        }
        if (finalReply || liveAttachments.length) {
            addMessage(
                'assistant',
                finalReply || '',
                null,
                null,
                null,
                null,
                null,
                finalAction,
                finalData ? finalData.assistant_message_id : null,
                false,
                { attachments: liveAttachments }
            );
        }
        updateMemoryCount();
        await loadSessions();
        status.textContent = t('status_ready');
    } catch (err) {
        showTyping(false);
        showToast('Gagal melanjutkan tugas Agent: ' + err.message);
        status.textContent = t('status_ready');
    }
}


// ============================================================================
// ShiroHaru Native Desktop & Antigravity Workspace Controller
// Optional Feature Flags, @ Mentions, / Global Skills, Google Auth & 3 API Keys
// ============================================================================

const DEFAULT_FEATURE_FLAGS = {
    showMemoryBase: false,
    showPipelineInspector: false,
    showCameraButton: false,
    showLegacyBotEndpoints: false,
    enableRoleplay: false,
    enableTrainingLogging: false
};

let uiFeatureFlags = { ...DEFAULT_FEATURE_FLAGS };
let sendKeyBehavior = localStorage.getItem('shiro_send_key') || 'enter';
let queuedBehavior = localStorage.getItem('shiro_queued_mode') || 'queue';
let currentInterfaceLayout = localStorage.getItem('shiro_interface_layout') || 'engineering';
let currentApprovalMode = 'ask';

let activeAtMentions = [];
let activeSlashSkills = [];
let cachedSkillsList = [];
let acMenuItems = [];
let acActiveIdx = 0;
let acActiveTrigger = null; // { type: '@' | '/', startIdx: number, query: string }

function loadFeatureFlags() {
    try {
        const raw = localStorage.getItem('shiro_ui_feature_flags');
        if (raw) {
            uiFeatureFlags = { ...DEFAULT_FEATURE_FLAGS, ...JSON.parse(raw) };
        }
    } catch (_) {
        uiFeatureFlags = { ...DEFAULT_FEATURE_FLAGS };
    }
    applyFeatureFlagsToDOM();
}

function applyFeatureFlagsToDOM() {
    document.querySelectorAll('[data-feature-flag]').forEach(el => {
        const key = el.getAttribute('data-feature-flag');
        const isEnabled = Boolean(uiFeatureFlags[key]);
        el.classList.toggle('hidden', !isEnabled);
    });
    if (typeof updateRoleplayModeUI === 'function') {
        updateRoleplayModeUI(Boolean(uiFeatureFlags.enableRoleplay));
    }
    if (typeof updateTrainingBannerUI === 'function') {
        updateTrainingBannerUI(Boolean(uiFeatureFlags.enableTrainingLogging));
    }
    syncOptionalFeatureTogglesUI();
}

function syncOptionalFeatureTogglesUI() {
    const map = {
        'flag-show-memory-base': 'showMemoryBase',
        'flag-show-pipeline': 'showPipelineInspector',
        'flag-show-camera': 'showCameraButton',
        'flag-show-legacy-api': 'showLegacyBotEndpoints'
    };
    Object.entries(map).forEach(([elId, flagKey]) => {
        const el = document.getElementById(elId);
        if (el) el.checked = Boolean(uiFeatureFlags[flagKey]);
    });
}

function toggleOptionalFeature(flagKey, enabled) {
    uiFeatureFlags[flagKey] = Boolean(enabled);
    try {
        localStorage.setItem('shiro_ui_feature_flags', JSON.stringify(uiFeatureFlags));
    } catch (_) {}
    applyFeatureFlagsToDOM();
    showToast(`${flagKey}: ${enabled ? 'Enabled' : 'Disabled'}`);
}

function setInterfaceLayout(layout) {
    currentInterfaceLayout = layout === 'knowledge' ? 'knowledge' : 'engineering';
    try { localStorage.setItem('shiro_interface_layout', currentInterfaceLayout); } catch (_) {}
    document.querySelectorAll('.ag-layout-card').forEach(card => {
        card.classList.toggle('active', card.dataset.layout === currentInterfaceLayout);
    });
    document.body.classList.toggle('layout-knowledge', currentInterfaceLayout === 'knowledge');
}

function setQueuedBehavior(mode) {
    queuedBehavior = mode === 'immediate' ? 'immediate' : 'queue';
    try { localStorage.setItem('shiro_queued_mode', queuedBehavior); } catch (_) {}
    document.querySelectorAll('#queued-mode-ctrl .ag-seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.val === queuedBehavior);
    });
}

function setSendKeyBehavior(mode) {
    sendKeyBehavior = mode === 'ctrl_enter' ? 'ctrl_enter' : 'enter';
    try { localStorage.setItem('shiro_send_key', sendKeyBehavior); } catch (_) {}
    document.querySelectorAll('#send-key-ctrl .ag-seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.val === sendKeyBehavior);
    });
}

function filterSettingsSearch(query) {
    const q = String(query || '').trim().toLowerCase();
    document.querySelectorAll('#settings-modal .ag-section-block').forEach(sec => {
        if (!q) {
            sec.style.display = '';
            return;
        }
        const terms = (sec.dataset.searchTerms || '').toLowerCase() + ' ' + sec.textContent.toLowerCase();
        sec.style.display = terms.includes(q) ? '' : 'none';
    });
}

function syncQuickSecurityPillUI(mode) {
    currentApprovalMode = mode || 'ask';
    const pill = document.getElementById('composer-security-pill');
    const icon = document.getElementById('composer-security-icon');
    const lbl = document.getElementById('composer-security-label');
    const isTurbo = currentApprovalMode === 'auto_all';
    if (pill) pill.classList.toggle('is-turbo', isTurbo);
    if (icon) icon.className = isTurbo ? 'ph ph-lightning' : 'ph ph-shield-check';
    if (lbl) lbl.textContent = isTurbo ? 'Turbo' : (currentApprovalMode === 'auto_safe' ? 'Balanced' : 'Default');
}

async function setQuickSecurityMode(mode) {
    const prevMode = currentApprovalMode || 'ask';
    const targetMode = mode || 'ask';
    syncQuickSecurityPillUI(targetMode);
    const modeSelInit = document.getElementById('agent-approval-mode');
    if (modeSelInit) modeSelInit.value = targetMode;
    try {
        const res = await fetch('/api/agent/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ approval_mode: targetMode })
        });
        const data = await res.json();
        if (res.ok && data.success) {
            const applied = data.approval_mode || targetMode;
            syncQuickSecurityPillUI(applied);
            const modeSel = document.getElementById('agent-approval-mode');
            if (modeSel) modeSel.value = applied;
            showToast(`Security mode: ${applied === 'auto_all' ? 'Turbo (Autonomous)' : 'Default (Confirmation)'}`);
        } else {
            syncQuickSecurityPillUI(prevMode);
        }
    } catch (e) {
        console.warn('Security mode update error:', e);
    }
}

function toggleQuickSecurityMode() {
    const next = currentApprovalMode === 'auto_all' ? 'ask' : 'auto_all';
    setQuickSecurityMode(next);
}

// --- @ Workspace Mentions & / Global Skills Autocomplete ---
function renderComposerContextChips() {
    const box = document.getElementById('composer-context-chips');
    if (!box) return;
    if (!activeAtMentions.length && !activeSlashSkills.length) {
        box.innerHTML = '';
        box.classList.add('hidden');
        return;
    }
    box.classList.remove('hidden');
    const skillHTML = activeSlashSkills.map((s, idx) => `
        <span class="ctx-chip is-skill">
            <i class="ph ph-terminal"></i>
            <span>/${escapeHtml(s)}</span>
            <button type="button" onclick="removeContextChip('skill', ${idx})" aria-label="Remove"><i class="ph ph-x"></i></button>
        </span>
    `).join('');
    const atHTML = activeAtMentions.map((m, idx) => `
        <span class="ctx-chip is-file">
            <i class="ph ph-at"></i>
            <span>${escapeHtml(m)}</span>
            <button type="button" onclick="removeContextChip('mention', ${idx})" aria-label="Remove"><i class="ph ph-x"></i></button>
        </span>
    `).join('');
    box.innerHTML = skillHTML + atHTML;
}

function removeContextChip(kind, idx) {
    if (kind === 'skill') activeSlashSkills.splice(idx, 1);
    else activeAtMentions.splice(idx, 1);
    renderComposerContextChips();
}

function clearComposerContextChips() {
    activeAtMentions = [];
    activeSlashSkills = [];
    renderComposerContextChips();
}

function insertTriggerChar(ch) {
    if (!userInput) return;
    const val = userInput.value || '';
    const needSpace = val.length > 0 && !/\s$/.test(val);
    userInput.value = val + (needSpace ? ' ' : '') + ch;
    userInput.focus();
    checkComposerAutocompleteTrigger();
}

function closeComposerAutocomplete() {
    const menu = document.getElementById('composer-autocomplete-menu');
    if (menu) {
        menu.classList.add('hidden');
        menu.innerHTML = '';
    }
    acActiveTrigger = null;
    acMenuItems = [];
    acActiveIdx = 0;
}

async function checkComposerAutocompleteTrigger() {
    if (!userInput) return;
    const pos = userInput.selectionStart || userInput.value.length;
    const beforeCursor = userInput.value.slice(0, pos);
    const match = beforeCursor.match(/(?:^|\s)([@/])([^\s]*)$/);
    if (!match) {
        closeComposerAutocomplete();
        return;
    }
    const sym = match[1];
    const query = match[2] || '';
    const tokenStart = beforeCursor.length - match[0].length + (match[0].startsWith(' ') || match[0].startsWith('\n') ? 1 : 0);
    acActiveTrigger = { type: sym, startIdx: tokenStart, endIdx: pos, query };

    if (sym === '@') {
        try {
            const res = await fetch(`/api/workspace/index?q=${encodeURIComponent(query)}&limit=18`);
            const data = await res.json();
            acMenuItems = (data.items || []).map(it => ({
                kind: 'mention',
                value: it.tag,
                title: it.label,
                sub: it.description,
                icon: it.type === 'folder' ? 'ph-folder' : (it.type === 'special' ? 'ph-cube' : 'ph-file-code')
            }));
            renderComposerAutocompleteMenu();
        } catch (_) {
            closeComposerAutocomplete();
        }
    } else if (sym === '/') {
        try {
            const res = await fetch(`/api/skills?q=${encodeURIComponent(query)}`);
            const data = await res.json();
            acMenuItems = (data.skills || []).slice(0, 18).map(sk => ({
                kind: 'skill',
                value: sk.name,
                title: `/${sk.name}`,
                sub: `[${sk.scope}] ${sk.description}`,
                icon: sk.scope === 'builtin' ? 'ph-lightning' : 'ph-terminal-window'
            }));
            renderComposerAutocompleteMenu();
        } catch (_) {
            closeComposerAutocomplete();
        }
    }
}

function renderComposerAutocompleteMenu() {
    const menu = document.getElementById('composer-autocomplete-menu');
    if (!menu) return;
    if (!acMenuItems.length) {
        closeComposerAutocomplete();
        return;
    }
    acActiveIdx = Math.max(0, Math.min(acActiveIdx, acMenuItems.length - 1));
    menu.classList.remove('hidden');
    menu.innerHTML = acMenuItems.map((it, idx) => `
        <button type="button" class="ac-menu-item ${idx === acActiveIdx ? 'is-active' : ''}" data-ac-idx="${idx}">
            <i class="ph ${it.icon}"></i>
            <span class="ac-item-title">${escapeHtml(it.title)}</span>
            <span class="ac-item-sub">${escapeHtml(it.sub || '')}</span>
        </button>
    `).join('');

    menu.querySelectorAll('.ac-menu-item').forEach(btn => {
        btn.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            applyComposerAutocompleteSelection(parseInt(btn.dataset.acIdx, 10));
        });
    });
}

function applyComposerAutocompleteSelection(idx) {
    const item = acMenuItems[idx];
    if (!item || !userInput || !acActiveTrigger) return;
    const val = userInput.value;
    const prefix = val.slice(0, acActiveTrigger.startIdx);
    const suffix = val.slice(acActiveTrigger.endIdx);

    if (item.kind === 'skill') {
        if (item.value === 'turbo') {
            userInput.value = (prefix + suffix).trim();
            closeComposerAutocomplete();
            setQuickSecurityMode('auto_all');
            return;
        }
        if (item.value === 'default') {
            userInput.value = (prefix + suffix).trim();
            closeComposerAutocomplete();
            setQuickSecurityMode('ask');
            return;
        }
        if (!activeSlashSkills.includes(item.value)) {
            activeSlashSkills.push(item.value);
        }
        userInput.value = (prefix + `/${item.value} ` + suffix).replace(/\s{2,}/g, ' ');
    } else {
        if (!activeAtMentions.includes(item.value)) {
            activeAtMentions.push(item.value);
        }
        userInput.value = (prefix + `@${item.value} ` + suffix).replace(/\s{2,}/g, ' ');
    }

    renderComposerContextChips();
    closeComposerAutocomplete();
    adjustInputHeight();
    userInput.focus();
}

function handleComposerAutocompleteKeydown(e) {
    const menu = document.getElementById('composer-autocomplete-menu');
    if (!menu || menu.classList.contains('hidden') || !acMenuItems.length) return false;
    if (e.key === 'ArrowDown') {
        e.preventDefault();
        acActiveIdx = (acActiveIdx + 1) % acMenuItems.length;
        renderComposerAutocompleteMenu();
        return true;
    }
    if (e.key === 'ArrowUp') {
        e.preventDefault();
        acActiveIdx = (acActiveIdx - 1 + acMenuItems.length) % acMenuItems.length;
        renderComposerAutocompleteMenu();
        return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applyComposerAutocompleteSelection(acActiveIdx);
        return true;
    }
    if (e.key === 'Escape') {
        e.preventDefault();
        closeComposerAutocomplete();
        return true;
    }
    return false;
}

// --- Commercial Plan, Entitlements, Model Registry, Personal Keys & Terms of Service Ban UI ---
let shiroProvidersState = null;
let shiroEntitlementsState = null;
let shiroLastBanPopupReason = '';
let shiroLastLockedModalModel = null;
window.__shiroIsBanned = false;
window.__shiroSelectedModelLocked = false;
window.__shiroModelsCatalog = null;

const SHIRO_DEFAULT_TIERS = [
    { id: 'low', label: 'Low', tokens: 190000 },
    { id: 'medium', label: 'Medium', tokens: 262144 },
    { id: 'high', label: 'High', tokens: 500000 },
    { id: 'extra_high', label: 'Extra High', tokens: 700000 },
    { id: 'ultra_high', label: 'Ultra High', tokens: 1000000 },
    { id: 'orchestrator', label: 'Orchestrator (Auto)', tokens: 262144, is_orchestrator: true },
];

const SHIRO_DEFAULT_MODELS = [
    { id: 'shiroharu-lyra2', label: 'ShiroHaru-Lyra-2', provider: 'shiroharu', tier: 'shiroharu', context_tiers: ['low', 'medium', 'high', 'extra_high', 'ultra_high', 'orchestrator'], personal_key_allowed: false, access: 'locked', expires_at: null, variants: [{ id: 'ShiroHaru-Lyra-2-Agent', label: 'ShiroHaru-Lyra-2 Agent' }, { id: 'ShiroHaru-Lyra-2-Fast', label: 'ShiroHaru-Lyra-2 Fast' }, { id: 'ShiroHaru-Lyra-2-Deep', label: 'ShiroHaru-Lyra-2 Deep' }] },
    { id: 'shiroharu', label: 'ShiroHaru-Lyra', provider: 'shiroharu', tier: 'shiroharu', context_tiers: ['low', 'medium', 'high', 'extra_high', 'ultra_high', 'orchestrator'], personal_key_allowed: false, access: 'locked', expires_at: null, variants: [{ id: 'ShiroHaru-Lyra-Agent', label: 'ShiroHaru-Lyra Agent' }, { id: 'ShiroHaru-Lyra-Fast', label: 'ShiroHaru-Lyra Fast' }, { id: 'ShiroHaru-Lyra-Deep', label: 'ShiroHaru-Lyra Deep' }] },
    {
        id: 'gemini-high', label: 'Gemini High', provider: 'gemini', tier: 'gemini_high', context_tiers: ['high', 'extra_high', 'ultra_high'], personal_key_allowed: true, access: 'locked', expires_at: null,
        variants: [
            { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
            { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
            { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
            { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
            { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
            { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
        ],
    },
    {
        id: 'gemini-flash', label: 'Gemini Flash', provider: 'gemini', tier: 'gemini_standard', context_tiers: ['low', 'medium', 'high'], personal_key_allowed: true, access: 'locked', expires_at: null,
        variants: [
            { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
            { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
            { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
            { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
            { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite' },
            { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' },
            { id: 'gemini-2.0-flash-lite', label: 'Gemini 2.0 Flash-Lite' },
        ],
    },
    {
        id: 'sandbase', label: 'Sandbase AI', provider: 'sandbase', tier: 'sandbase', context_tiers: ['low', 'medium', 'high', 'extra_high', 'ultra_high'], personal_key_allowed: true, access: 'locked', expires_at: null,
        variants: [
            { id: 'deepseek/deepseek-v4.1-flash:free', label: 'Sandbase Fast' },
            { id: 'deepseek/deepseek-v4-flash', label: 'Sandbase Standard' },
            { id: 'deepseek/deepseek-r1', label: 'Sandbase Reasoning' },
        ],
    },
];

function computeModelUiAccess(model, providers, entState) {
    if (isWebShellRuntime() || model?.access === 'included') {
        return { available: true, banned: false, disabled: false, route: 'server' };
    }
    const isBanned = Boolean(entState?.banned || entState?.user?.banned);
    if (isBanned) {
        return { available: false, banned: true, disabled: false, route: 'locked', reason: 'Akun diblokir (Terms of Service ShiroHaru).' };
    }
    if (model.access === 'disabled' || model.enabled === false) {
        return {
            available: false,
            banned: false,
            disabled: true,
            route: 'disabled',
            reason: model.disabled_reason || `Model ${model.label} sedang dinonaktifkan sementara oleh server.`,
        };
    }
    if (model.is_local || model.provider === 'local' || model.access === 'local') {
        return { available: true, banned: false, disabled: false, route: 'local_gguf' };
    }
    const role = String(entState?.user?.role || 'user').toLowerCase();
    const plan = role === 'owner' ? 'owner' : String(entState?.user?.plan || 'free').toLowerCase();
    const isPaidOrOwner = plan === 'owner' || plan === 'paid';
    const isNetworkOffline = (typeof navigator !== 'undefined' && navigator.onLine === false) || Boolean(entState?.network_offline);
    const serverOk = model.access === 'server' && !isNetworkOffline;

    if (serverOk) {
        return { available: true, banned: false, disabled: false, route: 'server' };
    }

    if (isPaidOrOwner) {
        return {
            available: false,
            banned: false,
            disabled: false,
            route: 'locked',
            reason: isNetworkOffline
                ? 'Koneksi internet perangkat Anda sedang terputus.'
                : 'Sinkronkan akses akun atau periksa status paket Anda.',
        };
    }

    const personalAllowed = model.provider !== 'shiroharu' && Boolean(model.personal_key_allowed ?? model.byok_allowed);
    const pkObj = providers?.personal_keys || providers?.byok || {};
    const hasGemKey = Boolean(pkObj?.google_studio?.has_key);
    const hasSbKey = Boolean(pkObj?.sandbase?.has_key && pkObj?.sandbase?.base_url);
    const personalOk = personalAllowed && (model.provider === 'gemini' ? hasGemKey : (model.provider === 'sandbase' ? hasSbKey : false));
    if (personalOk && !isNetworkOffline) {
        return { available: true, banned: false, disabled: false, route: 'personal_key' };
    }

    return {
        available: false,
        banned: false,
        disabled: false,
        route: 'locked',
        reason: isNetworkOffline
            ? 'Koneksi internet perangkat Anda sedang terputus.'
            : (personalAllowed
                ? 'Terkunci — membutuhkan paket Paid atau Personal Key Anda (paket Free).'
                : 'Terkunci — membutuhkan paket Paid ShiroHaru.'),
    };
}

function formatExpiryCountdown(expiresAt, isOwner) {
    if (isOwner) return { text: 'Active (Owner)', warn: false };
    if (!expiresAt) return { text: 'Active (Permanent)', warn: false };
    const expMs = Date.parse(expiresAt);
    if (!Number.isFinite(expMs)) return { text: 'Active', warn: false };
    const diffMs = expMs - Date.now();
    const dateStr = new Date(expMs).toISOString().slice(0, 10);
    if (diffMs <= 0) return { text: `Expired (${dateStr})`, warn: true, expired: true };
    const days = Math.ceil(diffMs / 86400000);
    if (days <= 1) {
        const hrs = Math.max(1, Math.ceil(diffMs / 3600000));
        return { text: `Active (expires ${dateStr}) — ${hrs}h left`, warn: true };
    }
    return { text: `Active (expires ${dateStr}) — ${days} days left`, warn: days <= 3 };
}

function openTosBanModal(reasonOverride = '') {
    const modal = document.getElementById('shiro-tos-ban-modal');
    const reasonEl = document.getElementById('sh-tos-ban-reason');
    const reason = String(reasonOverride || shiroEntitlementsState?.ban_reason || shiroEntitlementsState?.user?.ban_reason || 'Akun Anda diblokir karena melanggar Terms of Service ShiroHaru.');
    if (reasonEl) reasonEl.textContent = reason;
    if (modal) modal.classList.remove('hidden');
}

function closeTosBanModal() {
    const modal = document.getElementById('shiro-tos-ban-modal');
    if (modal) modal.classList.add('hidden');
}

function openModelLockModal(model, reasonText = '') {
    if (window.__shiroIsBanned) {
        openTosBanModal();
        return;
    }
    shiroLastLockedModalModel = model || null;
    const modal = document.getElementById('shiro-model-lock-modal');
    const titleEl = document.getElementById('sh-lock-modal-title');
    const reasonEl = document.getElementById('sh-lock-modal-reason');
    const subEl = document.getElementById('sh-lock-modal-subscribe-info');
    const personalKeyBtn = document.getElementById('sh-lock-modal-personal-key-btn');

    const role = String(shiroEntitlementsState?.user?.role || 'user').toLowerCase();
    const plan = role === 'owner' ? 'owner' : String(shiroEntitlementsState?.user?.plan || 'free').toLowerCase();
    const isPaidOrOwner = plan === 'owner' || plan === 'paid';
    const personalAllowed = !isPaidOrOwner && Boolean(model && (model.personal_key_allowed ?? model.byok_allowed) && model.provider !== 'shiroharu');

    if (titleEl) titleEl.textContent = model ? `${model.label} Terkunci` : 'Model Terkunci';
    if (reasonEl) {
        reasonEl.textContent = reasonText
            || (personalAllowed
                ? `Model ${model.label} membutuhkan paket Paid aktif atau Personal Key (paket Free).`
                : `Model ${model?.label || 'ShiroHaru-Lyra'} hanya tersedia dengan paket Paid aktif.`);
    }
    if (subEl) {
        subEl.textContent = shiroEntitlementsState?.subscribe_info
            || 'Hubungi admin ShiroHaru melalui Discord untuk aktivasi atau perpanjangan paket Paid.';
    }
    if (personalKeyBtn) {
        const showPk = Boolean(personalAllowed && !window.__shiroIsBanned);
        personalKeyBtn.classList.toggle('hidden', !showPk);
    }
    if (modal) modal.classList.remove('hidden');
}

function closeModelLockModal() {
    const modal = document.getElementById('shiro-model-lock-modal');
    if (modal) modal.classList.add('hidden');
}

function openPersonalKeyFromLockModal() {
    closeModelLockModal();
    if (typeof openSettings === 'function') openSettings('model');
    setTimeout(() => {
        const target = shiroLastLockedModalModel?.provider === 'sandbase'
            ? document.getElementById('prov-sandbase-key')
            : document.getElementById('prov-google-key');
        if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); target.focus(); }
    }, 120);
}

function openPlanFromLockModal() {
    closeModelLockModal();
    if (typeof openSettings === 'function') openSettings('model');
}

function openLockedModelNoticeForActive() {
    const models = (shiroEntitlementsState?.models?.length ? shiroEntitlementsState.models : SHIRO_DEFAULT_MODELS);
    const activeId = shiroProvidersState?.active_model_id;
    const m = models.find(x => x.id === activeId) || models[0];
    if (window.__shiroIsBanned) {
        openTosBanModal();
        return;
    }
    openModelLockModal(m);
}

function showActionToast(message, actionLabel = '', onAction = null) {
    if (typeof showToast === 'function') {
        showToast(message);
    }
    const toastEl = document.getElementById('toast') || document.querySelector('.toast');
    if (toastEl && actionLabel && typeof onAction === 'function') {
        const oldBtn = toastEl.querySelector('.sh-toast-action-btn');
        if (oldBtn) oldBtn.remove();
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sh-toast-action-btn';
        btn.textContent = actionLabel;
        btn.onclick = () => { btn.remove(); onAction(); };
        toastEl.appendChild(btn);
    }
}

function handleLlmErrorAction(llmErr) {
    if (!llmErr) return;
    const code = String(llmErr.code || '');
    const action = String(llmErr.action || '');
    const msg = String(llmErr.message || 'Permintaan gagal.');

    if (code === 'ACCOUNT_BANNED' || action === 'banned') {
        const banReason = llmErr.ban_reason || msg;
        shiroEntitlementsState = {
            ...(shiroEntitlementsState || {}),
            banned: true,
            ban_reason: banReason,
            models: (shiroEntitlementsState?.models || SHIRO_DEFAULT_MODELS).map(m => ({ ...m, access: 'locked', banned: true })),
        };
        renderCommercialModelUI();
        openTosBanModal(banReason);
        return;
    }
    if (action === 'relogin' || code === 'SESSION_INVALID') {
        showActionToast(msg, 'Sign In', () => { if (typeof openSettings === 'function') openSettings('account'); });
        return;
    }
    if (action === 'upgrade' || code === 'UPGRADE_REQUIRED') {
        showActionToast(`Update diperlukan: ${msg}`);
        return;
    }
    if (action === 'personal_key' || action === 'byok' || code === 'PERSONAL_KEY_MISSING' || code === 'PERSONAL_KEY_INVALID' || code === 'BYOK_KEY_MISSING' || code === 'BYOK_KEY_INVALID') {
        showActionToast(msg, 'Personal Key Settings', () => { if (typeof openSettings === 'function') openSettings('model'); });
        return;
    }
    if (action === 'subscribe' || code === 'MODEL_LOCKED' || code === 'ENTITLEMENT_EXPIRED') {
        const models = shiroEntitlementsState?.models || SHIRO_DEFAULT_MODELS;
        const m = models.find(x => x.id === llmErr.model) || models.find(x => x.id === shiroProvidersState?.active_model_id);
        openModelLockModal(m, msg);
        syncEntitlementsAccess(null, true);
        return;
    }
    if (action === 'retry') {
        showActionToast(msg, 'Retry', () => { if (typeof sendMessage === 'function') sendMessage(); });
        return;
    }
    if (typeof showToast === 'function') showToast(msg);
}

let shiroLastDiscordLinkCommand = '';
let shiroAutoSelectingModel = false;

function renderDiscordLinkCardUI(entState) {
    const user = entState?.user || null;
    const badge = document.getElementById('sh-discord-status-badge');
    const nameEl = document.getElementById('discord-panel-name');
    const subEl = document.getElementById('discord-panel-sub');
    const oauthBtn = document.getElementById('btn-discord-oauth');
    const codeBtn = document.getElementById('btn-discord-link-code');
    const joinBtn = document.getElementById('btn-discord-join-server');

    const linked = Boolean(user?.discord_linked || user?.discord_id);
    const dcLabel = user?.discord_username ? `@${user.discord_username}` : (user?.discord_id || '');

    if (badge) {
        badge.textContent = linked ? 'Tertaut' : 'Belum Tertaut';
        badge.style.opacity = linked ? '1' : '0.75';
    }
    if (nameEl) {
        nameEl.textContent = linked ? `Discord Tertaut (${dcLabel})` : 'Discord Belum Tertaut';
    }
    if (subEl) {
        subEl.textContent = linked
            ? `Terhubung ke akun ShiroHaru Anda${user?.discord_id ? ' (ID: ' + user.discord_id + ')' : ''}.`
            : 'Tautkan akun Discord agar admin dapat mengaktifkan akses penuh semua model langsung ke akun ini.';
    }
    if (oauthBtn) {
        oauthBtn.classList.toggle('hidden', !entState?.discord_oauth_enabled);
        oauthBtn.textContent = linked ? 'Ganti Discord' : 'Hubungkan Discord';
    }
    if (codeBtn) {
        codeBtn.textContent = linked ? 'Perbarui Tautan' : 'Buat Kode Tautan';
    }
    if (joinBtn) {
        const inv = String(entState?.discord_invite_url || '').trim();
        joinBtn.classList.toggle('hidden', !inv);
        if (inv) joinBtn.href = inv;
    }
}

async function requestDiscordLinkCodeUI() {
    const btn = document.getElementById('btn-discord-link-code');
    const box = document.getElementById('discord-link-code-box');
    const valEl = document.getElementById('discord-link-code-value');
    const hintEl = document.getElementById('discord-link-code-hint');
    if (btn) btn.disabled = true;
    try {
        const res = await fetch('/api/auth/discord/link-code', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success || !data.code) {
            if (data?.llm_error) handleLlmErrorAction(data.llm_error);
            else showToast(data.error || 'Silakan login akun Google terlebih dahulu sebelum membuat kode tautan Discord.');
            return;
        }
        shiroLastDiscordLinkCommand = `!linkshiro ${data.code}`;
        if (valEl) valEl.textContent = data.code;
        if (hintEl) hintEl.textContent = 'Klik Salin Verifikasi lalu kirimkan pesan tersebut di server/bot Discord ShiroHaru (berlaku 10 menit), kemudian klik Cek Status.';
        if (box) box.classList.remove('hidden');
        showToast(`Kode tautan Discord dibuat: ${data.code}`);
    } catch (e) {
        showToast('Gagal membuat kode tautan Discord: ' + e.message);
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function copyDiscordLinkCode() {
    if (!shiroLastDiscordLinkCommand) return;
    try {
        await navigator.clipboard.writeText(shiroLastDiscordLinkCommand);
        showToast(`Disalin: ${shiroLastDiscordLinkCommand}`);
    } catch (_) {
        showToast(shiroLastDiscordLinkCommand);
    }
}

async function startDiscordOAuthUI(mode = 'link') {
    try {
        const res = await fetch('/api/auth/discord/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success && data.auth_url) {
            if (!data.opened_by_host) {
                if (window.shiroDesktop?.openExternal) window.shiroDesktop.openExternal(data.auth_url);
                else window.open(data.auth_url, '_blank');
            }
            showToast('Membuka otorisasi Discord di browser...');
        } else {
            showToast(data.error || 'OAuth Discord tidak tersedia — gunakan tombol Buat Kode Tautan.');
        }
    } catch (e) {
        showToast('Gagal memulai koneksi Discord: ' + e.message);
    }
}

function showContinueTaskBanner(msg = '') {
    const banner = document.getElementById('sh-continue-task-banner');
    const msgEl = document.getElementById('sh-continue-task-msg');
    if (msgEl && msg) msgEl.textContent = msg;
    if (banner) banner.classList.remove('hidden');
}

function dismissContinueTaskBanner() {
    const banner = document.getElementById('sh-continue-task-banner');
    if (banner) banner.classList.add('hidden');
}

async function continueInterruptedTask() {
    if (!activeSessionId || isActiveSessionGenerating()) return;
    dismissContinueTaskBanner();
    showTyping(true, 'Melanjutkan tugas sebelumnya...');
    if (status) status.textContent = 'Melanjutkan tugas...';

    try {
        const activeProv = shiroProvidersState || {};
        const modelId = activeProv.active_model_id || 'gemini-flash';
        const tierId = activeProv.active_tier || activeLyraTier || 'ultra_high';
        const variantId = (activeProv.model_variants && modelId) ? (activeProv.model_variants[modelId] || null) : null;
        const res = await fetch('/api/agent/continue', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream, application/json' },
            body: JSON.stringify({
                session_id: activeSessionId,
                model_id: modelId,
                tier: tierId,
                ...(variantId ? { variant_id: variantId } : {}),
            }),
        });
        if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            throw new Error(errJson.error || 'Gagal melanjutkan tugas.');
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buf = '';
        let finalReply = '';
        let finalData = null;
        let contAttachments = [];

        const handleContLine = (line) => {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith('data:')) return;
            const raw = trimmed.slice(5).trim();
            if (!raw) return;
            try {
                const ev = JSON.parse(raw);
                if (ev.type === 'agent_plan') {
                    createOrUpdateAgentWorkspaceCard(ev.task_id, ev.plan, null, null);
                } else if (ev.type === 'agent_step') {
                    createOrUpdateAgentWorkspaceCard(ev.task_id, ev.plan, ev, null);
                    updateTypingStatus(`Langkah ${ev.step_index || ''}: ${ev.tool || ''} (${ev.status || 'done'})`);
                } else if (ev.type === 'agent_trace_step' && ev.step?.title) {
                    updateTypingStatus(ev.step.title);
                } else if (ev.type === 'approval_required') {
                    createOrUpdateAgentWorkspaceCard(ev.task_id, ev.plan, null, ev.pending_action);
                } else if (ev.type === 'chat_attachments') {
                    if (Array.isArray(ev.attachments) && ev.attachments.length) {
                        for (const att of ev.attachments) {
                            if (att && !contAttachments.some(a => a.id === att.id)) contAttachments.push(att);
                        }
                    }
                } else if (ev.type === 'task_interrupted' && ev.can_continue) {
                    showContinueTaskBanner(ev.reason || 'Tugas kembali terhenti. Klik Continue Task.');
                } else if (ev.type === 'token') {
                    finalReply += ev.token || '';
                } else if (ev.type === 'error') {
                    showToast('Error: ' + (ev.error || 'Unknown'));
                } else if (ev.type === 'done') {
                    finalData = ev;
                    if (ev.reply) finalReply = ev.reply;
                    if (Array.isArray(ev.attachments) && ev.attachments.length) {
                        for (const att of ev.attachments) {
                            if (att && !contAttachments.some(a => a.id === att.id)) contAttachments.push(att);
                        }
                    }
                }
            } catch (_) {}
        };

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop();
            for (const l of lines) handleContLine(l);
        }
        if (buf.trim()) {
            for (const l of buf.split('\n')) handleContLine(l);
        }
        showTyping(false);
        if (finalReply || contAttachments.length) {
            addMessage(
                'assistant',
                finalReply || '',
                null,
                null,
                null,
                null,
                null,
                null,
                finalData?.assistant_message_id || null,
                false,
                { attachments: contAttachments }
            );
        }
        await loadSessions();
        if (status) status.textContent = t('status_ready');
    } catch (e) {
        showTyping(false);
        showContinueTaskBanner(e.message || 'Gagal melanjutkan tugas.');
        showToast('Gagal melanjutkan tugas: ' + e.message);
        if (status) status.textContent = t('status_ready');
    }
}

function getEffectiveTierList(entState) {
    const cat = window.__shiroModelsCatalog;
    let baseList = null;
    if (cat && Array.isArray(cat.tiers) && cat.tiers.length) baseList = cat.tiers.slice();
    else if (entState && entState.tiers && typeof entState.tiers === 'object') {
        baseList = Array.isArray(entState.tiers) ? entState.tiers.slice() : Object.values(entState.tiers);
    } else {
        baseList = SHIRO_DEFAULT_TIERS.slice();
    }
    if (!baseList.some(t => t && t.id === 'orchestrator')) {
        baseList.push({ id: 'orchestrator', label: 'Orchestrator (Auto)', tokens: 262144, is_orchestrator: true });
    }
    return baseList;
}

function getEffectiveModelsList(entState) {
    const cat = window.__shiroModelsCatalog;
    if (cat && Array.isArray(cat.models) && cat.models.length) return cat.models;
    if (entState && Array.isArray(entState.models) && entState.models.length) return entState.models;
    return SHIRO_DEFAULT_MODELS;
}

let agSubFlyoutCloseTimer = null;
let agSubFlyoutAnchorEl = null;

function clearAgSubFlyoutHighlight() {
    document.querySelectorAll('#ag-model-menu .ag-mm-item.is-flyout-open').forEach(el => el.classList.remove('is-flyout-open'));
    agSubFlyoutAnchorEl = null;
}

function cancelCloseAgSubFlyout() {
    clearTimeout(agSubFlyoutCloseTimer);
}

function closeAgSubFlyouts() {
    clearTimeout(agSubFlyoutCloseTimer);
    const pop = document.getElementById('ag-model-sub-popover');
    if (pop) pop.classList.add('hidden');
    clearAgSubFlyoutHighlight();
}

function scheduleCloseAgSubFlyout() {
    clearTimeout(agSubFlyoutCloseTimer);
    agSubFlyoutCloseTimer = setTimeout(() => {
        closeAgSubFlyouts();
    }, 160);
}

function openAgTierFlyout(triggerEl, fromClick = false) {
    clearTimeout(agSubFlyoutCloseTimer);
    if (typeof agUsageCloseTimer !== 'undefined') clearTimeout(agUsageCloseTimer);
    if (typeof agUsagePinnedOpen !== 'undefined') agUsagePinnedOpen = false;
    if (typeof toggleAgUsagePopover === 'function') toggleAgUsagePopover(false);

    const pop = document.getElementById('ag-model-sub-popover');
    const titleEl = document.getElementById('ag-sub-flyout-title');
    const itemsEl = document.getElementById('ag-sub-flyout-items');
    if (!pop || !itemsEl) return;

    if (fromClick && !pop.classList.contains('hidden') && agSubFlyoutAnchorEl === triggerEl) {
        closeAgSubFlyouts();
        return;
    }

    const entState = shiroEntitlementsState || { models: SHIRO_DEFAULT_MODELS };
    const tiersList = getEffectiveTierList(entState);
    const curTier = shiroProvidersState?.active_tier || activeLyraTier || 'ultra_high';
    if (titleEl) titleEl.textContent = 'Reasoning Tier';
    const depthCue = {
        low: 'Fast',
        medium: 'Balanced',
        high: 'Deep',
        extra_high: 'Deep+',
        ultra_high: 'Max Deep',
        orchestrator: 'Auto Context',
    };
    itemsEl.innerHTML = tiersList.map(tItem => {
        const isSel = tItem.id === curTier;
        const cue = depthCue[tItem.id] || '';
        const disp = cue ? `${tItem.label || tItem.id} — ${cue}` : (tItem.label || tItem.id);
        return `<button type="button" class="ag-mm-item ${isSel ? 'is-selected' : ''}" data-tier-id="${escapeHtml(tItem.id)}" onclick="selectContextTierFromMenu('${escapeHtml(tItem.id)}'); closeAgSubFlyouts();">
            <span class="ag-mm-name">${escapeHtml(disp)}</span>
            <i class="ph ph-check ag-mm-check"></i>
        </button>`;
    }).join('');

    clearAgSubFlyoutHighlight();
    if (triggerEl) {
        triggerEl.classList.add('is-flyout-open');
        agSubFlyoutAnchorEl = triggerEl;
    }
    pop.classList.remove('hidden');
    if (typeof positionAgSubPopover === 'function') positionAgSubPopover(pop, triggerEl);
}

function openAgModelVariantFlyout(modelId, triggerEl, fromClick = false) {
    clearTimeout(agSubFlyoutCloseTimer);
    if (typeof agUsageCloseTimer !== 'undefined') clearTimeout(agUsageCloseTimer);
    if (typeof agUsagePinnedOpen !== 'undefined') agUsagePinnedOpen = false;
    if (typeof toggleAgUsagePopover === 'function') toggleAgUsagePopover(false);

    const pop = document.getElementById('ag-model-sub-popover');
    const titleEl = document.getElementById('ag-sub-flyout-title');
    const itemsEl = document.getElementById('ag-sub-flyout-items');
    if (!pop || !itemsEl) return;

    const entState = shiroEntitlementsState || { models: SHIRO_DEFAULT_MODELS };
    const modelsList = getEffectiveModelsList(entState);
    const m = modelsList.find(x => x.id === modelId);
    const mVars = Array.isArray(m?.variants) ? m.variants : [];
    if (!m || mVars.length <= 1) {
        closeAgSubFlyouts();
        return;
    }

    if (fromClick && !pop.classList.contains('hidden') && agSubFlyoutAnchorEl === triggerEl) {
        closeAgSubFlyouts();
        return;
    }

    const providers = shiroProvidersState || {};
    const isCurrentModel = providers.active_model_id === m.id;
    const curVariant = (providers.model_variants && providers.model_variants[m.id]) || mVars[0]?.id || '';
    if (titleEl) titleEl.textContent = m.label || modelId;
    itemsEl.innerHTML = mVars.map(v => {
        const isSel = isCurrentModel && v.id === curVariant;
        return `<button type="button" class="ag-mm-item ${isSel ? 'is-selected' : ''}" data-variant-id="${escapeHtml(v.id)}" onclick="selectComposerModelVariant('${escapeHtml(m.id)}', '${escapeHtml(v.id)}')">
            <span class="ag-mm-name">${escapeHtml(v.label || v.id)}</span>
            <i class="ph ph-check ag-mm-check"></i>
        </button>`;
    }).join('');

    clearAgSubFlyoutHighlight();
    if (triggerEl) {
        triggerEl.classList.add('is-flyout-open');
        agSubFlyoutAnchorEl = triggerEl;
    }
    pop.classList.remove('hidden');
    if (typeof positionAgSubPopover === 'function') positionAgSubPopover(pop, triggerEl);
}

function isShiroOrchestratorModel(m) {
    if (!m) return false;
    const id = String(m.id || '').toLowerCase();
    const prov = String(m.provider || '').toLowerCase();
    return prov === 'shiroharu'
        || id === 'shiroharu'
        || id === 'shiroharu-lyra2'
        || (Array.isArray(m.context_tiers) && m.context_tiers.includes('orchestrator'));
}

function openAgOrchestratorFlyout(triggerEl, fromClick = false) {
    clearTimeout(agSubFlyoutCloseTimer);
    if (typeof agUsageCloseTimer !== 'undefined') clearTimeout(agUsageCloseTimer);
    if (typeof agUsagePinnedOpen !== 'undefined') agUsagePinnedOpen = false;
    if (typeof toggleAgUsagePopover === 'function') toggleAgUsagePopover(false);

    const pop = document.getElementById('ag-model-sub-popover');
    const titleEl = document.getElementById('ag-sub-flyout-title');
    const itemsEl = document.getElementById('ag-sub-flyout-items');
    if (!pop || !itemsEl) return;

    if (fromClick && !pop.classList.contains('hidden') && agSubFlyoutAnchorEl === triggerEl) {
        closeAgSubFlyouts();
        return;
    }

    const providers = shiroProvidersState || {};
    const entState = shiroEntitlementsState || { models: SHIRO_DEFAULT_MODELS };
    const allModels = getEffectiveModelsList(entState);
    const shiroModels = allModels.filter(isShiroOrchestratorModel);
    const modelsList = shiroModels.length ? shiroModels : allModels.filter(m => String(m.id || '').toLowerCase().includes('shiro'));
    const curTier = providers.active_tier || activeLyraTier || 'ultra_high';
    const curModelId = providers.active_model_id || modelsList[0]?.id || '';
    const isOrchActive = curTier === 'orchestrator';

    if (titleEl) titleEl.textContent = currentLang === 'en' ? 'Orchestrator · ShiroHaru Models' : 'Orchestrator · Model ShiroHaru';

    const rows = [];
    modelsList.forEach(m => {
        const acc = computeModelUiAccess(m, providers, entState);
        const mVars = Array.isArray(m.variants) ? m.variants : [];
        const lockIcon = acc.banned
            ? '<i class="ph ph-warning-circle" style="color:#f87171;"></i>'
            : (acc.disabled
                ? '<i class="ph ph-power" style="color:#94a3b8;"></i>'
                : (!acc.available ? '<i class="ph ph-lock-simple" style="color:#fbbf24;"></i>' : ''));
        if (mVars.length > 1) {
            const curVar = (providers.model_variants && providers.model_variants[m.id]) || mVars[0]?.id || '';
            mVars.forEach(v => {
                const isSel = isOrchActive && curModelId === m.id && curVar === v.id;
                rows.push(`<button type="button" class="ag-mm-item ${isSel ? 'is-selected' : ''} ${!acc.available ? 'is-locked-model' : ''}" data-orch-model-id="${escapeHtml(m.id)}" data-orch-variant-id="${escapeHtml(v.id)}" onclick="selectOrchestratorModel('${escapeHtml(m.id)}', '${escapeHtml(v.id)}')">
                    <span class="ag-mm-name">${lockIcon} ${escapeHtml(v.label || m.label)}</span>
                    <i class="ph ph-check ag-mm-check"></i>
                </button>`);
            });
        } else {
            const isSel = isOrchActive && curModelId === m.id;
            rows.push(`<button type="button" class="ag-mm-item ${isSel ? 'is-selected' : ''} ${!acc.available ? 'is-locked-model' : ''}" data-orch-model-id="${escapeHtml(m.id)}" onclick="selectOrchestratorModel('${escapeHtml(m.id)}', '')">
                <span class="ag-mm-name">${lockIcon} ${escapeHtml(m.label)}</span>
                <i class="ph ph-check ag-mm-check"></i>
            </button>`);
        }
    });

    itemsEl.innerHTML = rows.join('');

    clearAgSubFlyoutHighlight();
    if (triggerEl) {
        triggerEl.classList.add('is-flyout-open');
        agSubFlyoutAnchorEl = triggerEl;
    }
    pop.classList.remove('hidden');
    if (typeof positionAgSubPopover === 'function') positionAgSubPopover(pop, triggerEl);
}

async function selectOrchestratorModel(modelId, variantId = '') {
    closeAgSubFlyouts();
    closeAgModelMenu();
    if (window.__shiroIsBanned) {
        openTosBanModal();
        return;
    }
    const entState = shiroEntitlementsState || { models: SHIRO_DEFAULT_MODELS };
    const modelsList = getEffectiveModelsList(entState);
    const m = modelsList.find(x => x.id === modelId);
    if (!m) {
        showToast('Model tidak dikenal.');
        return;
    }
    const acc = computeModelUiAccess(m, shiroProvidersState, entState);
    if (acc.disabled) {
        showToast(acc.reason || `Model ${m.label} sedang dinonaktifkan sementara oleh server.`);
        return;
    }
    if (!acc.available) {
        openModelLockModal(m, acc.reason);
        return;
    }

    activeLyraTier = 'orchestrator';
    try { localStorage.setItem('shiro_lyra_tier', 'orchestrator'); } catch (_) {}
    if (shiroProvidersState) {
        shiroProvidersState.active_tier = 'orchestrator';
        shiroProvidersState.active_model_id = m.id;
        if (variantId) {
            if (!shiroProvidersState.model_variants) shiroProvidersState.model_variants = {};
            shiroProvidersState.model_variants[m.id] = variantId;
        }
        renderCommercialModelUI();
    }

    const varObj = variantId && Array.isArray(m.variants) ? m.variants.find(v => v.id === variantId) : null;
    const chosenLabel = varObj?.label || m.label;

    try {
        if (isWebShellRuntime()) {
            await fetch('/api/models/context-tier', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tier: 'orchestrator', defer_reload: true }),
            });
            const res = await fetch('/api/models/switch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: m.raw_path || m.id }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success && shiroProvidersState) {
                shiroProvidersState.active_model_id = data.current_model || m.id;
                shiroProvidersState.active_tier = 'orchestrator';
                renderCommercialModelUI();
            }
            showToast(currentLang === 'en' ? `Orchestrator enabled · ${chosenLabel}` : `Orchestrator aktif · ${chosenLabel}`);
            return;
        }

        const payload = {
            active_tier: 'orchestrator',
            active_model_id: m.id,
        };
        if (variantId) {
            payload.model_variants = { [m.id]: variantId };
        }
        const res = await fetch('/api/models/switch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showToast(data.error || (currentLang === 'en' ? 'Failed to enable Orchestrator mode.' : 'Gagal mengaktifkan mode Orchestrator.'));
            return;
        }
        if (shiroProvidersState) {
            shiroProvidersState.active_tier = data.active_tier || 'orchestrator';
            if (data.active_model_id) shiroProvidersState.active_model_id = data.active_model_id;
            if (data.model_variants) shiroProvidersState.model_variants = data.model_variants;
        }
        renderCommercialModelUI();
        showToast(currentLang === 'en' ? `Orchestrator enabled · ${chosenLabel}` : `Orchestrator aktif · ${chosenLabel}`);
    } catch (e) {
        showToast('Gagal mengaktifkan Orchestrator: ' + e.message);
    }
}

async function toggleOrchestratorMode(triggerEl) {
    const curModelId = shiroProvidersState?.active_model_id;
    const entState = shiroEntitlementsState || { models: SHIRO_DEFAULT_MODELS };
    const modelsList = getEffectiveModelsList(entState);
    const shiroModels = modelsList.filter(isShiroOrchestratorModel);
    const activeModel = shiroModels.find(m => m.id === curModelId) || shiroModels[0];
    if (!activeModel) {
        openAgOrchestratorFlyout(triggerEl, true);
        return;
    }
    const curVar = (shiroProvidersState?.model_variants && shiroProvidersState.model_variants[activeModel.id]) || '';
    await selectOrchestratorModel(activeModel.id, curVar);
}

async function selectComposerModelVariant(modelId, variantId) {
    closeAgSubFlyouts();
    closeAgModelMenu();
    if (window.__shiroIsBanned) {
        openTosBanModal();
        return;
    }
    const modelsList = getEffectiveModelsList(shiroEntitlementsState);
    const m = modelsList.find(x => x.id === modelId);
    if (!m) {
        showToast('Model tidak dikenal.');
        return;
    }
    const acc = computeModelUiAccess(m, shiroProvidersState, shiroEntitlementsState);
    if (acc.disabled) {
        showToast(acc.reason || `Model ${m.label} sedang dinonaktifkan sementara oleh server.`);
        return;
    }
    if (!acc.available) {
        openModelLockModal(m, acc.reason);
        return;
    }
    if (m.id === 'local-gguf') {
        showToast('Memuat ulang model .gguf lokal...');
    } else if (shiroProvidersState) {
        shiroProvidersState.active_model_id = m.id;
        if (!shiroProvidersState.model_variants) shiroProvidersState.model_variants = {};
        shiroProvidersState.model_variants[m.id] = variantId;
        renderCommercialModelUI();
    }
    try {
        const res = await fetch('/api/models/switch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                active_model_id: m.id,
                model_variants: { [m.id]: variantId },
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showToast(data.error || 'Gagal mengganti model.');
            if (m.id === 'local-gguf') await loadModels();
            return;
        }
        if (shiroProvidersState) {
            if (data.active_model_id) shiroProvidersState.active_model_id = data.active_model_id;
            if (data.model_variants) shiroProvidersState.model_variants = data.model_variants;
        }
        if (m.id === 'local-gguf') {
            await loadModels();
        } else {
            renderCommercialModelUI();
        }
        const varObj = (m.variants || []).find(v => v.id === variantId);
        showToast(`Model dipilih: ${varObj?.label || m.label}`);
    } catch (e) {
        showToast('Gagal mengganti model: ' + e.message);
    }
}

function renderCommercialModelUI() {
    const providers = shiroProvidersState || { active_model_id: 'gemini-flash', active_tier: 'ultra_high', model_variants: {}, personal_keys: { google_studio: {}, sandbase: {} }, connectors: { gemini_mcp: { enabled: false } } };
    const entState = shiroEntitlementsState || { user: null, entitlements: {}, models: SHIRO_DEFAULT_MODELS, subscribe_info: '', offline: false, banned: false, ban_reason: '' };
    const models = getEffectiveModelsList(entState);
    const tiers = getEffectiveTierList(entState);

    renderDiscordLinkCardUI(entState);

    const isBanned = Boolean(entState.banned || entState.user?.banned);
    const banReason = String(entState.ban_reason || entState.user?.ban_reason || 'Akun Anda diblokir karena melanggar Terms of Service ShiroHaru.');
    const wasBanned = window.__shiroIsBanned;
    window.__shiroIsBanned = isBanned;

    const role = String(entState.user?.role || 'user').toLowerCase();
    const plan = isBanned ? 'banned' : (role === 'owner' ? 'owner' : String(entState.user?.plan || 'free').toLowerCase());
    const isPaidOrOwner = plan === 'owner' || plan === 'paid';

    const pkSection = document.getElementById('personal-key-section');
    if (pkSection) {
        pkSection.classList.toggle('hidden', isPaidOrOwner || isBanned);
    }

    const badgeEl = document.getElementById('sh-plan-badge');
    if (badgeEl) {
        badgeEl.className = 'sh-plan-badge ' + (isBanned ? 'is-banned' : (plan === 'owner' ? 'is-owner' : (plan === 'paid' ? 'is-paid' : 'is-free')));
        badgeEl.textContent = isBanned ? 'LOCKED — BANNED' : plan.toUpperCase();
    }
    const emailEl = document.getElementById('sh-plan-account-email');
    if (emailEl) {
        const dcInfo = entState.user?.discord_username ? ` • Discord: @${entState.user.discord_username}` : '';
        if (entState.user?.email) {
            emailEl.textContent = `${entState.user.display_name ? entState.user.display_name + ' • ' : ''}${entState.user.email}${dcInfo}`;
        } else if (window.__shiroLocalAccount?.email) {
            const loc = window.__shiroLocalAccount;
            emailEl.textContent = window.__shiroNeedsRelogin
                ? `${loc.name ? loc.name + ' • ' : ''}${loc.email} (Perlu Masuk Ulang untuk sinkronisasi akses)`
                : `${loc.name ? loc.name + ' • ' : ''}${loc.email} (Menunggu sinkronisasi akses...)`;
        } else {
            emailEl.textContent = 'Belum login akun Google (Personal Key Free plan)';
        }
    }
    const syncLbl = document.getElementById('sh-last-synced-label');
    if (syncLbl) {
        syncLbl.textContent = entState.last_synced_at
            ? `Last synced: ${new Date(entState.last_synced_at).toLocaleTimeString()}`
            : 'Last synced: -';
    }
    const subBox = document.getElementById('sh-subscribe-info-box');
    if (subBox && entState.subscribe_info) {
        subBox.textContent = entState.subscribe_info;
    }

    const isOffline = ((typeof navigator !== 'undefined' && navigator.onLine === false) || Boolean(entState.network_offline)) && !isBanned;
    document.getElementById('sh-settings-offline-banner')?.classList.toggle('hidden', !isOffline);
    document.getElementById('sh-chat-offline-banner')?.classList.toggle('hidden', !isOffline);
    document.getElementById('ag-model-offline-note')?.classList.toggle('hidden', !isOffline);

    const setBanBanner = document.getElementById('sh-settings-ban-banner');
    const chatBanBanner = document.getElementById('sh-chat-ban-banner');
    if (setBanBanner) {
        setBanBanner.classList.toggle('hidden', !isBanned);
        const msgEl = document.getElementById('sh-settings-ban-msg');
        if (msgEl) msgEl.textContent = banReason;
    }
    if (chatBanBanner) {
        chatBanBanner.classList.toggle('hidden', !isBanned);
        const msgEl = document.getElementById('sh-chat-ban-banner-msg');
        if (msgEl) msgEl.textContent = banReason;
    }

    if (isBanned && (!wasBanned || shiroLastBanPopupReason !== banReason)) {
        shiroLastBanPopupReason = banReason;
        openTosBanModal(banReason);
    }

    const activeTier = providers.active_tier || activeLyraTier || 'ultra_high';
    const tierOptHtml = tiers.map(tItem => `<option value="${escapeHtml(tItem.id)}" ${tItem.id === activeTier ? 'selected' : ''}>${escapeHtml(tItem.label || tItem.id)}</option>`).join('');
    ['ag-tier-select', 'settings-tier-select'].forEach(selId => {
        const el = document.getElementById(selId);
        if (el) {
            el.innerHTML = tierOptHtml;
            el.value = activeTier;
        }
    });
    const orchCapRow = document.getElementById('orchestrator-cap-row');
    if (orchCapRow) {
        orchCapRow.classList.toggle('hidden', activeTier !== 'orchestrator');
    }
    const orchCapSel = document.getElementById('settings-orchestrator-cap');
    if (orchCapSel) {
        try {
            const savedCap = localStorage.getItem('shiro_orchestrator_cap') || '256k';
            orchCapSel.value = savedCap;
        } catch (_) {}
    }

    const filteredModels = activeTier === 'orchestrator'
        ? models
        : models.filter(m => !Array.isArray(m.context_tiers) || m.context_tiers.length === 0 || m.context_tiers.includes(activeTier));
    const displayModels = filteredModels.length ? filteredModels : models;

    const activeSel = document.getElementById('active-model-select');
    const curActive = providers.active_model_id || displayModels[0]?.id || '';
    if (activeSel) {
        activeSel.innerHTML = displayModels.map(m => (
            `<option value="${escapeHtml(m.id)}" ${curActive === m.id ? 'selected' : ''}>${escapeHtml(m.label)}</option>`
        )).join('');
    }

    const activeModelObj = models.find(m => m.id === curActive) || displayModels[0] || null;
    const varSel = document.getElementById('settings-variant-select');
    const varRow = document.getElementById('settings-variant-row');
    const modelVariants = Array.isArray(activeModelObj?.variants) ? activeModelObj.variants : [];
    const curVariant = (providers.model_variants && activeModelObj)
        ? (providers.model_variants[activeModelObj.id] || modelVariants[0]?.id || '')
        : (modelVariants[0]?.id || '');
    if (varSel) {
        if (modelVariants.length > 0) {
            varSel.innerHTML = modelVariants.map(v => `<option value="${escapeHtml(v.id)}" ${v.id === curVariant ? 'selected' : ''}>${escapeHtml(v.label || v.id)}</option>`).join('');
            if (varRow) varRow.classList.remove('hidden');
        } else {
            varSel.innerHTML = '<option value="">Default</option>';
            if (varRow) varRow.classList.add('hidden');
        }
    }

    const menuItemsWrap = document.getElementById('ag-model-menu-items');
    if (menuItemsWrap) {
        const isOrchSelected = activeTier === 'orchestrator';
        const shiroModels = models.filter(isShiroOrchestratorModel);
        const orchModelObj = (isShiroOrchestratorModel(activeModelObj) ? activeModelObj : null) || shiroModels[0] || null;
        const orchCurVar = (providers.model_variants && orchModelObj)
            ? (providers.model_variants[orchModelObj.id] || '')
            : '';
        const orchVarObj = orchModelObj && Array.isArray(orchModelObj.variants) && orchModelObj.variants.length > 1
            ? orchModelObj.variants.find(v => v.id === orchCurVar)
            : null;
        const orchSubLabel = orchVarObj ? orchVarObj.label : (orchModelObj ? orchModelObj.label : 'Auto');
        const modelsHtml = displayModels.map(m => {
            const acc = computeModelUiAccess(m, providers, entState);
            const selected = !isOrchSelected && curActive === m.id;
            const lockIcon = acc.banned
                ? '<i class="ph ph-warning-circle" style="color:#f87171;"></i>'
                : (acc.disabled
                    ? '<i class="ph ph-power" style="color:#94a3b8;"></i>'
                    : (!acc.available ? '<i class="ph ph-lock-simple" style="color:#fbbf24;"></i>' : ''));
            const mVars = Array.isArray(m.variants) ? m.variants : [];
            const hasSubFlyout = mVars.length > 1;
            const selVarId = (providers.model_variants && providers.model_variants[m.id]) || mVars[0]?.id || '';
            const selVarObj = mVars.find(v => v.id === selVarId);
            const hoverAttrs = hasSubFlyout
                ? `onmouseenter="openAgModelVariantFlyout('${escapeHtml(m.id)}', this)" onmouseleave="scheduleCloseAgSubFlyout()"`
                : `onmouseenter="closeAgSubFlyouts(); toggleAgUsagePopover(false);"`;
            const rightIconsHtml = hasSubFlyout
                ? `<span class="ag-mm-right-icons">
                    ${selected && selVarObj ? `<span class="ag-mm-sub-label">${escapeHtml(selVarObj.label)}</span>` : ''}
                    <i class="ph ph-check ag-mm-check"></i>
                    <i class="ph ph-caret-right ag-mm-caret"></i>
                </span>`
                : `<i class="ph ph-check ag-mm-check"></i>`;
            return `<button type="button" class="ag-mm-item ${selected ? 'is-selected' : ''} ${!acc.available ? 'is-locked-model' : ''}" data-model-id="${escapeHtml(m.id)}" data-testid="model-item-${escapeHtml(m.id)}" ${hoverAttrs} onclick="selectComposerModel('${escapeHtml(m.id)}', this)">
                <span class="ag-mm-name">${lockIcon} ${escapeHtml(m.label)}</span>
                ${rightIconsHtml}
            </button>`;
        }).join('');
        const orchTooltip = currentLang === 'en'
            ? 'ShiroHaru only: dynamically allocates context based on prompt complexity (does not use a fixed 1M window like Ultra High).'
            : 'Khusus ShiroHaru: mengalokasikan konteks dinamis sesuai kompleksitas pertanyaan (tidak memakan 1M token statis seperti Ultra High).';
        const orchRowHtml = `<div class="ag-mm-sep"></div>
            <button type="button" class="ag-mm-item ag-mm-orch-row ag-mm-flyout-trigger ${isOrchSelected ? 'is-selected' : ''}" id="ag-orchestrator-row-btn" data-testid="model-item-orchestrator" data-tooltip="${escapeHtml(orchTooltip)}" title="${escapeHtml(orchTooltip)}" onmouseenter="openAgOrchestratorFlyout(this)" onmouseleave="scheduleCloseAgSubFlyout()" onclick="toggleOrchestratorMode(this)">
                <span class="ag-mm-name">
                    <i class="ph ph-flow-arrow"></i>
                    <span>Orchestrator</span>
                    <span class="ag-mm-sub-label ag-mm-orch-sub">${escapeHtml(orchSubLabel)}</span>
                    <span class="ag-mm-badge">Auto</span>
                </span>
                <span class="ag-mm-right-icons">
                    <i class="ph ph-check ag-mm-check"></i>
                    <i class="ph ph-caret-right ag-mm-caret"></i>
                </span>
            </button>`;
        menuItemsWrap.innerHTML = modelsHtml + orchRowHtml;
    }

    const activeAccess = activeModelObj ? computeModelUiAccess(activeModelObj, providers, entState) : { available: false, banned: isBanned };
    window.__shiroSelectedModelLocked = Boolean(isBanned || !activeModelObj || !activeAccess.available);

    if (!isBanned && !providers.active_model_id && !shiroAutoSelectingModel) {
        const firstServer = models.find(m => {
            const a = computeModelUiAccess(m, providers, entState);
            return a.available && a.route === 'server';
        });
        if (firstServer) {
            shiroAutoSelectingModel = true;
            fetch('/api/providers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ active_model_id: firstServer.id }),
            }).then(r => r.json()).then(d => {
                if (d?.success && shiroProvidersState) {
                    shiroProvidersState.active_model_id = d.active_model_id;
                    renderCommercialModelUI();
                }
            }).catch(() => {}).finally(() => { shiroAutoSelectingModel = false; });
        }
    }

    const pickerLabel = document.getElementById('ag-model-picker-label');
    const tierLabelObj = tiers.find(t => t.id === activeTier);
    const tierShort = tierLabelObj ? (tierLabelObj.label || activeTier) : activeTier;
    const mmTierLbl = document.getElementById('ag-mm-tier-current-label');
    if (mmTierLbl) mmTierLbl.textContent = tierShort;
    const activeVarObj = activeModelObj && Array.isArray(activeModelObj.variants) && activeModelObj.variants.length > 1
        ? activeModelObj.variants.find(v => v.id === curVariant)
        : null;
    const activeDisplayName = activeVarObj ? activeVarObj.label : (activeModelObj ? activeModelObj.label : '');
    const displayTxt = isBanned
        ? 'Terkunci'
        : (activeTier === 'orchestrator'
            ? (activeDisplayName ? `Orchestrator · ${activeDisplayName}` : 'Orchestrator')
            : (activeDisplayName ? `${activeDisplayName} · ${tierShort}` : 'Pilih Model'));
    if (pickerLabel) pickerLabel.textContent = displayTxt;

    const mmPlan = document.getElementById('ag-mm-plan-label');
    if (mmPlan) mmPlan.textContent = isBanned ? 'LOCKED' : plan.toUpperCase();
    const upPlan = document.getElementById('ag-up-plan-title');
    if (upPlan) upPlan.textContent = isBanned ? 'ShiroHaru (Terkunci)' : `ShiroHaru ${plan.toUpperCase()}`;

    const sendButton = document.getElementById('send-btn');
    if (sendButton && !isActiveSessionGenerating()) {
        sendButton.disabled = false;
        sendButton.title = isBanned
            ? 'Akun diblokir (Terms of Service ShiroHaru)'
            : (activeAccess.disabled ? activeAccess.reason : 'Kirim pesan');
    }
}

async function selectContextTierFromMenu(tierId) {
    if (!tierId) return;
    activeLyraTier = tierId;
    if (shiroProvidersState) shiroProvidersState.active_tier = tierId;
    try { localStorage.setItem('shiro_lyra_tier', tierId); } catch (_) {}

    const entState = shiroEntitlementsState || { models: SHIRO_DEFAULT_MODELS };
    const models = getEffectiveModelsList(entState);
    const curModelId = shiroProvidersState?.active_model_id;
    const curModelObj = models.find(m => m.id === curModelId);
    const tiers = getEffectiveTierList(entState);
    const tierObj = tiers.find(t => t.id === tierId);
    let nextModelId = curModelId;
    if (curModelObj && Array.isArray(curModelObj.context_tiers) && !curModelObj.context_tiers.includes(tierId)) {
        nextModelId = tierObj?.default_model_id || models.find(m => m.context_tiers?.includes(tierId))?.id || curModelId;
    }

    renderCommercialModelUI();
    try {
        if (isWebShellRuntime()) {
            const res = await fetch('/api/models/context-tier', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tier: tierId, defer_reload: true }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success && shiroProvidersState) {
                shiroProvidersState.active_tier = data.lyra_tier || tierId;
                activeLyraTier = data.lyra_tier || tierId;
                renderCommercialModelUI();
            }
            showToast(`Penalaran: ${tierObj?.label || tierId}`);
            return;
        }
        const res = await fetch('/api/models/switch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                active_tier: tierId,
                ...(nextModelId && nextModelId !== curModelId ? { active_model_id: nextModelId } : {}),
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success && shiroProvidersState) {
            shiroProvidersState.active_tier = data.active_tier || tierId;
            if (data.active_model_id) shiroProvidersState.active_model_id = data.active_model_id;
            renderCommercialModelUI();
        }
        showToast(`Tier: ${tierObj?.label || tierId}`);
    } catch (_) {}
}

async function onSettingsTierChange(tierId) {
    await selectContextTierFromMenu(tierId);
}

function onOrchestratorCapChange(capVal) {
    const clean = String(capVal || '256k').toLowerCase();
    try { localStorage.setItem('shiro_orchestrator_cap', clean); } catch (_) {}
    if (typeof showToast === 'function') {
        showToast(`Orchestrator Max Context Cap: ${clean.toUpperCase()}`);
    }
}

function renderOrchestratorDecisionPill(msgEl, decision) {
    if (!msgEl || !decision || typeof decision !== 'object') return;
    const bubble = msgEl.querySelector('.bubble');
    if (!bubble) return;
    bubble.querySelectorAll('.orchestrator-decision-wrap').forEach(el => el.remove());

    const label = decision.badge_label || `Auto-Context: ${Math.round((Number(decision.target_context_tokens) || 32768) / 1024)}K`;
    const alloc = decision.allocation || {};
    const rows = [
        ['System & Persona', Number(alloc.system_persona_pct) || 0],
        ['Active Task/Code', Number(alloc.active_files_and_prompt_pct) || 0],
        ['Semantic Memory', Number(alloc.semantic_memory_pct) || 0],
        ['History Window', Number(alloc.history_window_pct) || 0],
        ['Output Reserve', Number(alloc.thinking_and_output_reserve_pct) || 0],
    ];

    const wrap = document.createElement('div');
    wrap.className = 'orchestrator-decision-wrap';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'orchestrator-decision-pill';
    btn.innerHTML = `<i class="ph ph-cpu"></i><span>${escapeHtml(label)}</span>`;

    const detail = document.createElement('div');
    detail.className = 'orchestrator-decision-detail hidden';
    const pathTxt = Array.isArray(decision.stage_path) ? decision.stage_path.join(' → ') : 'Fast Gate';
    const barsHtml = rows.map(([name, pct]) => (
        `<div class="orchestrator-alloc-row"><span>${escapeHtml(name)}</span><div class="orchestrator-alloc-bar"><div class="orchestrator-alloc-fill" style="width:${Math.max(0, Math.min(100, pct))}%"></div></div><span>${pct}%</span></div>`
    )).join('');
    detail.innerHTML = `
        <div class="orchestrator-brief">${escapeHtml(decision.reasoning_brief || 'Alokasi konteks dipilih otomatis oleh Orchestrator.')}</div>
        <div style="font-size:11px;margin-bottom:6px;opacity:0.8;">${escapeHtml(pathTxt)} · Overhead: ${Number(decision.overhead_ms || 0).toFixed(1)} ms · Efisiensi: ${Number(decision.efficiency_pct || 0).toFixed(1)}%</div>
        ${barsHtml}
    `;
    btn.addEventListener('click', () => {
        detail.classList.toggle('hidden');
    });
    wrap.appendChild(btn);
    wrap.appendChild(detail);
    bubble.appendChild(wrap);
}

async function onSettingsVariantChange(variantId) {
    const modelId = shiroProvidersState?.active_model_id;
    if (!modelId || !variantId) return;
    await onComposerVariantChange(modelId, variantId);
}

async function onComposerVariantChange(modelId, variantId) {
    if (!modelId || !variantId) return;
    if (shiroProvidersState) {
        if (!shiroProvidersState.model_variants) shiroProvidersState.model_variants = {};
        shiroProvidersState.model_variants[modelId] = variantId;
        renderCommercialModelUI();
    }
    try {
        await fetch('/api/models/switch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model_variants: { [modelId]: variantId } }),
        });
    } catch (_) {}
}

async function loadProviderSettings() {
    try {
        const res = await fetch('/api/providers');
        if (!res.ok) return;
        const data = await res.json();
        shiroProvidersState = data;
        if (data.entitlements_state) {
            shiroEntitlementsState = data.entitlements_state;
        }

        const pKeys = data.personal_keys || data.byok || {};
        if (pKeys.sandbase) {
            const k = document.getElementById('prov-sandbase-key');
            const u = document.getElementById('prov-sandbase-url');
            const m = document.getElementById('prov-sandbase-model');
            const rmBtn = document.getElementById('remove-sandbase-personal-key-btn');
            const stEl = document.getElementById('personal-key-sandbase-status');
            if (k) k.value = pKeys.sandbase.api_key_masked || '';
            if (u) u.value = pKeys.sandbase.base_url || '';
            if (m) m.value = pKeys.sandbase.model || '';
            if (rmBtn) rmBtn.classList.toggle('hidden', !pKeys.sandbase.has_key);
            if (stEl) stEl.textContent = pKeys.sandbase.has_key ? 'Personal Key tersimpan terenkripsi.' : '';
        }
        if (pKeys.google_studio) {
            const k = document.getElementById('prov-google-key');
            const m = document.getElementById('prov-google-model');
            const cm = document.getElementById('prov-google-custom-model');
            const rmBtn = document.getElementById('remove-google-personal-key-btn');
            const stEl = document.getElementById('personal-key-google-status');
            if (k) k.value = pKeys.google_studio.api_key_masked || '';
            if (m && pKeys.google_studio.model) {
                if (!Array.from(m.options).some(o => o.value === pKeys.google_studio.model)) {
                    const opt = document.createElement('option');
                    opt.value = pKeys.google_studio.model;
                    opt.textContent = pKeys.google_studio.model;
                    m.appendChild(opt);
                }
                m.value = pKeys.google_studio.model;
            }
            if (cm) cm.value = pKeys.google_studio.custom_model_id || '';
            if (rmBtn) rmBtn.classList.toggle('hidden', !pKeys.google_studio.has_key);
            if (stEl) stEl.textContent = pKeys.google_studio.has_key ? 'Personal Key tersimpan terenkripsi.' : '';
        }

        const mcpToggle = document.getElementById('connector-gemini-mcp-toggle');
        if (mcpToggle) mcpToggle.checked = Boolean(data.connectors?.gemini_mcp?.enabled);

        renderCommercialModelUI();
        if (typeof loadAiErrorLogs === 'function') loadAiErrorLogs();
    } catch (e) {
        console.warn('Error loading provider settings:', e);
    }
}

async function syncEntitlementsAccess(btnEl = null, silent = false) {
    const spinner = document.getElementById('sh-sync-spinner');
    if (btnEl) btnEl.disabled = true;
    if (spinner) spinner.classList.add('sh-spin');
    try {
        const res = await fetch('/api/entitlements/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: silent ? 'auto' : 'manual' }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
            shiroEntitlementsState = data;
            if (data.providers) shiroProvidersState = data.providers;
            if (typeof data.needs_relogin === 'boolean') window.__shiroNeedsRelogin = data.needs_relogin;
            renderCommercialModelUI();
            if (!silent && typeof showToast === 'function') {
                if (data.banned) {
                    showToast('Akun diblokir (Terms of Service ShiroHaru)');
                } else if (data.network_offline || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
                    showToast('Koneksi internet terputus. Periksa jaringan Anda.');
                } else if (data.needs_relogin || (!data.user && window.__shiroLocalAccount)) {
                    showActionToast('Sesi akun perlu diperbarui untuk menyinkronkan akses.', 'Masuk Ulang', () => startGoogleLogin(true));
                } else if (data.user && !data.sync_error) {
                    const planTag = String(data.user.role === 'owner' ? 'OWNER' : (data.user.plan || 'active')).toUpperCase();
                    showToast(`Akses akun berhasil disinkronkan (${planTag}).`);
                } else {
                    showToast(data.sync_error || 'Sinkronisasi belum berhasil. Coba lagi sebentar.');
                }
            }
            if (typeof loadAuthSession === 'function') loadAuthSession();
            if (typeof loadUsageQuota === 'function') loadUsageQuota();
        } else if (!silent && typeof showToast === 'function') {
            showToast(data.error || 'Gagal menyinkronkan akses.');
        }
    } catch (e) {
        if (!silent && typeof showToast === 'function') showToast('Gagal sinkronisasi: ' + e.message);
    } finally {
        if (btnEl) btnEl.disabled = false;
        if (spinner) spinner.classList.remove('sh-spin');
    }
}

async function onSettingsActiveModelChange(modelId) {
    if (!modelId) return;
    await selectComposerModel(modelId);
}

async function toggleGeminiMcpConnector(enabled) {
    try {
        const res = await fetch('/api/gemini-bridge/toggle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: Boolean(enabled) }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
            if (shiroProvidersState) {
                shiroProvidersState.connectors = { gemini_mcp: { enabled: Boolean(enabled) } };
            }
            if (typeof showToast === 'function') showToast(enabled ? 'Konektor Gemini MCP diaktifkan.' : 'Konektor Gemini MCP dinonaktifkan.');
        }
    } catch (e) {
        if (typeof showToast === 'function') showToast('Gagal mengubah konektor Gemini MCP: ' + e.message);
    }
}

function updateModelPillFromProvider(data) {
    if (data) {
        shiroProvidersState = data;
        if (data.entitlements_state) shiroEntitlementsState = data.entitlements_state;
    }
    renderCommercialModelUI();
}

async function savePersonalKey(providerId, btnEl = null) {
    const oldTxt = btnEl ? btnEl.textContent : '';
    const statusId = providerId === 'sandbase' ? 'personal-key-sandbase-status' : 'personal-key-google-status';
    const statusEl = document.getElementById(statusId);
    const body = { provider: providerId };
    if (providerId === 'sandbase') {
        body.api_key = document.getElementById('prov-sandbase-key')?.value.trim() || '';
        body.base_url = document.getElementById('prov-sandbase-url')?.value.trim() || '';
        body.model = document.getElementById('prov-sandbase-model')?.value.trim() || '';
    } else {
        body.api_key = document.getElementById('prov-google-key')?.value.trim() || '';
        body.model = document.getElementById('prov-google-model')?.value || 'gemini-2.5-flash';
        body.custom_model_id = document.getElementById('prov-google-custom-model')?.value.trim() || '';
    }
    if (!body.api_key || body.api_key.includes('...')) {
        showToast('Masukkan API key baru terlebih dahulu.');
        return;
    }
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Validating...'; }
    if (statusEl) statusEl.textContent = 'Memvalidasi key...';
    try {
        const res = await fetch('/api/providers/personal-key', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            const errMsg = data.error || 'Personal Key tidak valid dan tidak disimpan.';
            if (statusEl) statusEl.textContent = errMsg;
            showToast(errMsg);
            return;
        }
        if (statusEl) statusEl.textContent = data.detail || 'Personal Key valid dan tersimpan.';
        showToast('Personal Key valid & berhasil disimpan.');
        await loadProviderSettings();
    } catch (e) {
        if (statusEl) statusEl.textContent = e.message;
        showToast('Gagal menyimpan Personal Key: ' + e.message);
    } finally {
        if (btnEl) { btnEl.disabled = false; btnEl.textContent = oldTxt || 'Save Key'; }
    }
}

async function removePersonalKey(providerId, btnEl = null) {
    if (btnEl) btnEl.disabled = true;
    try {
        const res = await fetch(`/api/providers/personal-key/${encodeURIComponent(providerId)}`, { method: 'DELETE' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
            showToast('Personal Key dihapus.');
            await loadProviderSettings();
        } else {
            showToast(data.error || 'Gagal menghapus Personal Key.');
        }
    } catch (e) {
        showToast('Gagal menghapus Personal Key: ' + e.message);
    } finally {
        if (btnEl) btnEl.disabled = false;
    }
}

async function testProvider(providerId, btnEl) {
    const oldTxt = btnEl ? btnEl.textContent : '';
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Testing...'; }
    let config = {};
    if (providerId === 'sandbase') {
        config = {
            api_key: document.getElementById('prov-sandbase-key')?.value.trim() || '',
            base_url: document.getElementById('prov-sandbase-url')?.value.trim() || '',
            model: document.getElementById('prov-sandbase-model')?.value.trim() || ''
        };
    } else if (providerId === 'google_studio') {
        config = {
            api_key: document.getElementById('prov-google-key')?.value.trim() || ''
        };
    }
    try {
        const res = await fetch('/api/providers/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: providerId, config })
        });
        const data = await res.json();
        showToast(data.success ? data.message : (data.error || 'Koneksi gagal'));
        if (data.success && typeof loadProviderSettings === 'function') {
            await loadProviderSettings();
        }
    } catch (e) {
        showToast('Error pengujian koneksi: ' + e.message);
    } finally {
        if (btnEl) { btnEl.disabled = false; btnEl.textContent = oldTxt; }
    }
}

async function fetchGeminiModels() {
    const key = document.getElementById('prov-google-key')?.value.trim() || '';
    try {
        const res = await fetch('/api/providers/gemini-models', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ api_key: key.includes('...') ? '' : key })
        });
        const data = await res.json();
        const sel = document.getElementById('prov-google-model');
        if (sel && Array.isArray(data.models) && data.models.length) {
            const cur = sel.value;
            const ids = data.models.map(m => (typeof m === 'string' ? m : m.id)).filter(Boolean);
            sel.innerHTML = ids.map(id => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`).join('');
            if (cur && ids.includes(cur)) sel.value = cur;
            showToast(`Memuat ${ids.length} versi model Gemini`);
        }
    } catch (e) {
        showToast('Gagal mengambil daftar model Gemini');
    }
}

// --- Google Auth & Per-Account Sync ---
async function loadAuthSession() {
    try {
        const res = await fetch('/api/auth/session');
        if (!res.ok) return;
        const data = await res.json();
        const acc = data.account;
        window.__shiroLocalAccount = acc || null;
        window.__shiroNeedsRelogin = Boolean(data.needs_relogin);
        if (data.entitlements_state) {
            shiroEntitlementsState = data.entitlements_state;
        }
        renderCommercialModelUI();
        const nameTxt = acc ? acc.name : t('sign_in_google');
        const emailTxt = acc ? (acc.email || 'Authenticated') : t('sync_sessions_projects');
        const initial = acc && acc.name ? acc.name[0].toUpperCase() : 'G';
        const avatarSrc = acc ? (acc.avatar_url || acc.picture || '') : '';
        const fallbackAttr = escapeHtml(initial);
        const picHtml = avatarSrc
            ? `<img src="${escapeHtml(avatarSrc)}" alt="" referrerpolicy="no-referrer" onerror="this.parentElement.textContent='${fallbackAttr}'">`
            : fallbackAttr;

        ['sidebar-account-avatar', 'settings-footer-avatar', 'auth-panel-avatar'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.innerHTML = picHtml;
        });
        ['sidebar-account-name', 'settings-footer-name'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.textContent = nameTxt;
        });
        ['sidebar-account-email', 'settings-footer-email'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.textContent = emailTxt;
        });
        const pName = document.getElementById('auth-panel-name');
        const pEmail = document.getElementById('auth-panel-email');
        const btnIn = document.getElementById('btn-google-signin');
        const btnOut = document.getElementById('btn-google-logout');
        const sideOut = document.getElementById('sidebar-google-logout-btn');
        const devSuffix = data.is_developer ? ' · Developer Unlimited' : '';
        if (pName) pName.textContent = acc ? (acc.name + devSuffix) : (currentLang === 'id' ? 'Belum Masuk' : 'Not Signed In');
        if (pEmail) pEmail.textContent = acc ? acc.email : (currentLang === 'id' ? 'Masuk langsung dengan Google (Tanpa Setup)' : 'Sign in directly with Google (No Setup Required)');
        if (btnIn) {
            btnIn.textContent = acc ? (currentLang === 'id' ? 'Ganti Akun' : 'Switch Account') : (currentLang === 'id' ? 'Masuk dengan Google' : 'Sign in with Google');
            btnIn.classList.toggle('btn-primary', !acc);
            btnIn.classList.toggle('btn-secondary', Boolean(acc));
        }
        if (btnOut) btnOut.classList.toggle('hidden', !acc);
        if (sideOut) sideOut.classList.toggle('hidden', !acc);
        if (typeof loadGeminiBridgeStatus === 'function') loadGeminiBridgeStatus(false);
        if (data.quota) renderUsageQuotaUI(data.quota);
        const routeBadge = document.getElementById('gateway-route-badge');
        if (routeBadge) {
            const connected = Boolean(data.gateway_connected || data.gateway_authenticated);
            routeBadge.textContent = connected
                ? (currentLang === 'id' ? 'Auto-Failover Aktif' : 'Auto-Failover Active')
                : (currentLang === 'id' ? 'Menunggu Koneksi' : 'Connecting');
        }
    } catch (e) {
        console.warn('Auth session check error:', e);
    }
}

let googleLoginPollTimer = null;
let lastAuthEmailToast = '';
let isGoogleLoginInFlight = false;

async function startGoogleLogin(switchAccount = false) {
    if (isGoogleLoginInFlight) return;
    isGoogleLoginInFlight = true;

    if (googleLoginPollTimer) {
        clearInterval(googleLoginPollTimer);
        googleLoginPollTimer = null;
    }
    try {
        const res = await fetch('/api/auth/google/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ open_browser: true, switch_account: Boolean(switchAccount) })
        });
        const data = await res.json();
        if (data.already_signed_in) {
            await loadAuthSession();
            if (typeof loadProviderSettings === 'function') await loadProviderSettings();
            showToast('Already signed in');
            return;
        }
        if (data.success && data.auth_url) {
            if (!data.opened_by_host) {
                if (window.shiroDesktop && typeof window.shiroDesktop.openExternal === 'function') {
                    window.shiroDesktop.openExternal(data.auth_url);
                } else {
                    window.open(data.auth_url, '_blank');
                }
            }
            let pollCount = 0;
            googleLoginPollTimer = setInterval(async () => {
                pollCount += 1;
                if (pollCount > 120) {
                    clearInterval(googleLoginPollTimer);
                    googleLoginPollTimer = null;
                    return;
                }
                try {
                    const sRes = await fetch('/api/auth/session');
                    const sData = await sRes.json();
                    if (sData.authenticated && sData.account) {
                        clearInterval(googleLoginPollTimer);
                        googleLoginPollTimer = null;
                        await loadAuthSession();
                        if (typeof loadProviderSettings === 'function') await loadProviderSettings();
                        loadProjectsList();
                        loadUsageQuota();
                        loadSessions();
                        const signedEmail = sData.account.email || sData.account.name || 'Google';
                        if (signedEmail !== lastAuthEmailToast) {
                            lastAuthEmailToast = signedEmail;
                            showToast(`Signed in: ${signedEmail}`);
                        }
                    }
                } catch (_) {}
            }, 1500);
        } else {
            showToast(data.error || data.message || 'Failed to start sign-in');
        }
    } catch (e) {
        showToast('Failed to start sign-in: ' + e.message);
    } finally {
        isGoogleLoginInFlight = false;
    }
}

async function resyncServerRouteUI(btn) {
    if (btn) btn.disabled = true;
    try {
        const res = await fetch('/api/auth/reconnect-gateway', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (data && data.entitlements_state) {
            shiroEntitlementsState = data.entitlements_state;
            renderCommercialModelUI();
        }
        await loadAuthSession();
        showToast(data?.gateway_connected ? 'Rute layanan berhasil disinkronkan' : 'Mencari rute layanan aktif...');
    } catch (_) {
        showToast('Gagal memperbarui rute layanan');
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function logoutGoogleAccount() {
    await fetch('/api/auth/logout', { method: 'POST' });
    if (window.shiroDesktop && typeof window.shiroDesktop.googleNativeLogout === 'function') {
        await window.shiroDesktop.googleNativeLogout();
    }
    lastAuthEmailToast = '';
    loadAuthSession();
    loadUsageQuota();
    loadProjectsList();
    loadSessions();
    showToast('Signed out');
}

// --- Usage Quota (5-Hour + 7-Day Weekly + Developer Unlimited) ---
async function loadUsageQuota() {
    try {
        const res = await fetch('/api/usage');
        if (!res.ok) return;
        const quota = await res.json();
        renderUsageQuotaUI(quota);
    } catch (_) {}
}

function renderUsageQuotaUI(q) {
    if (!q) return;
    const badge = document.getElementById('quota-plan-badge');
    const fhVal = document.getElementById('quota-5h-value');
    const fhFill = document.getElementById('quota-5h-fill');
    const fhReset = document.getElementById('quota-5h-reset');
    const wkVal = document.getElementById('quota-7d-value');
    const wkFill = document.getElementById('quota-7d-fill');
    const wkReset = document.getElementById('quota-7d-reset');

    if (badge) {
        badge.textContent = q.plan_label || (q.unlimited ? 'Developer · Unlimited' : 'Standard Plan');
    }
    if (q.unlimited) {
        if (fhVal) fhVal.textContent = `${q.five_hour?.used || 0} / Unlimited`;
        if (fhFill) fhFill.style.width = '100%';
        if (fhReset) fhReset.textContent = 'Developer account verified — No 5-hour quota limit';
        if (wkVal) wkVal.textContent = `${q.weekly?.used || 0} / Unlimited`;
        if (wkFill) wkFill.style.width = '100%';
        if (wkReset) wkReset.textContent = 'Developer account verified — No 7-day weekly limit';
        return;
    }

    const fh = q.five_hour || { used: 0, limit: 40, reset_at: null };
    const wk = q.weekly || { used: 0, limit: 250, reset_at: null };
    const fhPct = fh.limit ? Math.min(100, Math.round((fh.used / fh.limit) * 100)) : 0;
    const wkPct = wk.limit ? Math.min(100, Math.round((wk.used / wk.limit) * 100)) : 0;

    if (fhVal) fhVal.textContent = `${fh.used} / ${fh.limit}`;
    if (fhFill) fhFill.style.width = `${fhPct}%`;
    if (fhReset) fhReset.textContent = fh.reset_at ? `Resets at ${new Date(fh.reset_at).toLocaleTimeString()}` : 'Resets every 5 hours';

    if (wkVal) wkVal.textContent = `${wk.used} / ${wk.limit}`;
    if (wkFill) wkFill.style.width = `${wkPct}%`;
    if (wkReset) wkReset.textContent = wk.reset_at ? `Resets on ${new Date(wk.reset_at).toLocaleDateString()}` : 'Resets every 7 days';
    updateUsagePopoverUI(q);
}

function formatResetCountdown(ms, fallbackText) {
    if (!ms || ms <= 0) return fallbackText;
    const totalMin = Math.max(1, Math.round(ms / 60000));
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    const prefix = currentLang === 'id' ? 'Reset dalam ' : 'Resets in ';
    if (days > 0) return `${prefix}${days}d ${hours}h`;
    if (hours > 0) return `${prefix}${hours}h ${mins}m`;
    return `${prefix}${mins}m`;
}

let lastQuotaSnapshot = null;

function updateUsagePopoverUI(q) {
    if (!q) return;
    lastQuotaSnapshot = q;
    const circumference = 56.55;
    const planLabelEl = document.getElementById('ag-mm-plan-label');
    const upPlanTitle = document.getElementById('ag-up-plan-title');
    const upAccSub = document.getElementById('ag-up-account-sub');
    const isDev = Boolean(q.unlimited || q.is_developer);
    const planText = isDev
        ? (currentLang === 'id' ? 'Developer · Tanpa Batas' : 'Developer · Unlimited')
        : (currentLang === 'id' ? 'ShiroHaru Standar' : 'ShiroHaru Standard');

    if (planLabelEl) planLabelEl.textContent = planText;
    if (upPlanTitle) upPlanTitle.textContent = planText;
    if (upAccSub) {
        upAccSub.textContent = q.account_email || (currentLang === 'id' ? 'Workspace Lokal' : 'Local Workspace');
    }

    const wk = q.weekly || {};
    const fh = q.five_hour || {};
    const wkPct = isDev ? 100 : (typeof wk.percent_left === 'number' ? Math.max(0, Math.min(100, wk.percent_left)) : (wk.limit ? Math.max(0, Math.round(((wk.limit - (wk.used || 0)) / wk.limit) * 100)) : 100));
    const fhPct = isDev ? 100 : (typeof fh.percent_left === 'number' ? Math.max(0, Math.min(100, fh.percent_left)) : (fh.limit ? Math.max(0, Math.round(((fh.limit - (fh.used || 0)) / fh.limit) * 100)) : 100));

    const wkPctEl = document.getElementById('ag-up-weekly-pct');
    const fhPctEl = document.getElementById('ag-up-5h-pct');
    const wkRingEl = document.getElementById('ag-up-weekly-ring');
    const fhRingEl = document.getElementById('ag-up-5h-ring');
    const wkResetEl = document.getElementById('ag-up-weekly-reset');
    const fhResetEl = document.getElementById('ag-up-5h-reset');

    const leftSuffix = currentLang === 'id' ? '% tersisa' : '% left';
    if (wkPctEl) wkPctEl.textContent = `${wkPct}${leftSuffix}`;
    if (fhPctEl) fhPctEl.textContent = `${fhPct}${leftSuffix}`;
    if (wkRingEl) wkRingEl.style.strokeDashoffset = (circumference * (1 - wkPct / 100)).toFixed(2);
    if (fhRingEl) fhRingEl.style.strokeDashoffset = (circumference * (1 - fhPct / 100)).toFixed(2);

    if (wkResetEl) {
        wkResetEl.textContent = isDev
            ? (currentLang === 'id' ? `Terpakai: ${wk.used || 0} · Tanpa batas` : `Used: ${wk.used || 0} · Unlimited`)
            : formatResetCountdown(wk.resets_in_ms, currentLang === 'id' ? 'Reset setiap 7 hari' : 'Resets in 7d');
    }
    if (fhResetEl) {
        fhResetEl.textContent = isDev
            ? (currentLang === 'id' ? `Sesi 5j: ${fh.used || 0} · Tanpa batas` : `5h session: ${fh.used || 0} · Unlimited`)
            : formatResetCountdown(fh.resets_in_ms, currentLang === 'id' ? 'Reset setiap 5 jam' : 'Resets in 5h');
    }
}

function toggleComposerPlusMenu(forceOpen) {
    const menu = document.getElementById('composer-plus-menu');
    const btn = document.getElementById('composer-plus-btn');
    if (!menu) return;
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !shouldOpen);
    if (btn) btn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
    if (shouldOpen) closeAgModelMenu();
}

function closeComposerPlusMenu() {
    toggleComposerPlusMenu(false);
}

let agUsageCloseTimer = null;
let agLyraCloseTimer = null;
let agUsagePinnedOpen = false;

function positionAgModelMenu() {
    const menu = document.getElementById('ag-model-menu');
    const btn = document.getElementById('ag-model-picker-btn');
    if (!menu || !btn || menu.classList.contains('hidden')) return;
    const btnRect = btn.getBoundingClientRect();
    const menuWidth = menu.offsetWidth || 280;
    const left = Math.max(8, Math.min(btnRect.left, window.innerWidth - menuWidth - 8));
    const bottom = Math.max(8, window.innerHeight - btnRect.top + 8);
    menu.style.left = `${left}px`;
    menu.style.right = 'auto';
    menu.style.top = 'auto';
    menu.style.bottom = `${bottom}px`;
}

function positionAgSubPopover(popoverEl, anchorEl) {
    const menu = document.getElementById('ag-model-menu');
    if (!popoverEl || !menu || menu.classList.contains('hidden') || popoverEl.classList.contains('hidden')) return;
    const menuRect = menu.getBoundingClientRect();
    const anchorRect = anchorEl ? anchorEl.getBoundingClientRect() : menuRect;
    const popWidth = popoverEl.offsetWidth || 260;
    const popHeight = popoverEl.offsetHeight || 180;

    if (menuRect.right + 8 + popWidth <= window.innerWidth - 10) {
        const left = menuRect.right + 8;
        const maxTop = Math.max(8, window.innerHeight - popHeight - 8);
        const top = Math.max(8, Math.min(anchorRect.top - 6, maxTop));
        popoverEl.style.left = `${left}px`;
        popoverEl.style.top = `${top}px`;
        popoverEl.style.bottom = 'auto';
        popoverEl.style.right = 'auto';
    } else if (menuRect.left - 8 - popWidth >= 10) {
        const left = menuRect.left - 8 - popWidth;
        const maxTop = Math.max(8, window.innerHeight - popHeight - 8);
        const top = Math.max(8, Math.min(anchorRect.top - 6, maxTop));
        popoverEl.style.left = `${left}px`;
        popoverEl.style.top = `${top}px`;
        popoverEl.style.bottom = 'auto';
        popoverEl.style.right = 'auto';
    } else {
        const left = Math.max(8, Math.min(menuRect.left, window.innerWidth - popWidth - 8));
        const bottom = Math.max(8, window.innerHeight - menuRect.top + 8);
        popoverEl.style.left = `${left}px`;
        popoverEl.style.top = 'auto';
        popoverEl.style.bottom = `${bottom}px`;
        popoverEl.style.right = 'auto';
    }
}

function toggleAgLyraSubmenu(forceOpen) {
    const sub = document.getElementById('ag-lyra-tier-submenu');
    if (!sub) return;
    const shouldOpen = Boolean(forceOpen);
    if (shouldOpen) {
        agUsagePinnedOpen = false;
        clearTimeout(agUsageCloseTimer);
        const pop = document.getElementById('ag-usage-popover');
        if (pop) pop.classList.add('hidden');
    }
    sub.classList.toggle('hidden', !shouldOpen);
    if (shouldOpen) {
        syncLyraSubmenuSelection();
        const anchor = sub.closest('.ag-mm-tier-parent');
        positionAgSubPopover(sub, anchor);
    }
}

function syncLyraSubmenuSelection() {
    const sub = document.getElementById('ag-lyra-tier-submenu');
    const badge = document.getElementById('ag-mm-lyra-tier-badge');
    const cur = (typeof activeLyraTier !== 'undefined' && activeLyraTier) ? activeLyraTier : 'high';
    const shortLabels = { low: 'Low', medium: 'Medium', high: 'High', extra_high: 'Extra High', ultra_high: 'Ultra High' };
    if (badge) badge.textContent = shortLabels[cur] || 'High';
    if (sub) {
        sub.querySelectorAll('.ag-mm-item[data-lyra-tier]').forEach(el => {
            el.classList.toggle('is-selected', el.getAttribute('data-lyra-tier') === cur);
        });
    }
}

function toggleAgModelMenu(forceOpen) {
    const menu = document.getElementById('ag-model-menu');
    const btn = document.getElementById('ag-model-picker-btn');
    if (!menu) return;
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !shouldOpen);
    if (btn) btn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
    if (!shouldOpen) {
        clearTimeout(agUsageCloseTimer);
        clearTimeout(agLyraCloseTimer);
        agUsagePinnedOpen = false;
        toggleAgUsagePopover(false);
        toggleAgLyraSubmenu(false);
        if (typeof window.closeAgSubFlyouts === 'function') window.closeAgSubFlyouts();
    } else {
        closeComposerPlusMenu();
        renderCommercialModelUI();
        syncLyraSubmenuSelection();
        positionAgModelMenu();
    }
}

function closeAgModelMenu() {
    toggleAgModelMenu(false);
}

function toggleAgUsagePopover(forceOpen, fromClick = false) {
    const pop = document.getElementById('ag-usage-popover');
    if (!pop) return;
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : pop.classList.contains('hidden');
    if (fromClick) {
        agUsagePinnedOpen = shouldOpen;
    } else if (!shouldOpen) {
        agUsagePinnedOpen = false;
    }
    if (shouldOpen) {
        clearTimeout(agLyraCloseTimer);
        if (typeof window.closeAgSubFlyouts === 'function') window.closeAgSubFlyouts();
        const sub = document.getElementById('ag-lyra-tier-submenu');
        if (sub) sub.classList.add('hidden');
    }
    pop.classList.toggle('hidden', !shouldOpen);
    if (shouldOpen) {
        const trigger = document.getElementById('ag-view-usage-btn');
        positionAgSubPopover(pop, trigger);
        if (typeof loadUsageQuota === 'function') loadUsageQuota();
    }
}

function initAgModelPickerEvents() {
    const menu = document.getElementById('ag-model-menu');
    const usageBtn = document.getElementById('ag-view-usage-btn');
    const usagePop = document.getElementById('ag-usage-popover');
    const tierParent = menu ? menu.querySelector('.ag-mm-tier-parent') : null;
    if (!menu || menu.dataset.eventsBound === '1') return;
    menu.dataset.eventsBound = '1';

    if (usageBtn) {
        usageBtn.addEventListener('mouseenter', () => {
            clearTimeout(agUsageCloseTimer);
            clearTimeout(agLyraCloseTimer);
            toggleAgUsagePopover(true, false);
        });
        usageBtn.addEventListener('mouseleave', () => {
            if (agUsagePinnedOpen) return;
            clearTimeout(agUsageCloseTimer);
            agUsageCloseTimer = setTimeout(() => toggleAgUsagePopover(false), 150);
        });
    }
    if (usagePop) {
        usagePop.addEventListener('mouseenter', () => {
            clearTimeout(agUsageCloseTimer);
        });
        usagePop.addEventListener('mouseleave', () => {
            if (agUsagePinnedOpen) return;
            clearTimeout(agUsageCloseTimer);
            agUsageCloseTimer = setTimeout(() => toggleAgUsagePopover(false), 150);
        });
    }
    if (tierParent) {
        tierParent.addEventListener('mouseenter', () => {
            clearTimeout(agLyraCloseTimer);
            clearTimeout(agUsageCloseTimer);
            agUsagePinnedOpen = false;
            toggleAgUsagePopover(false);
            toggleAgLyraSubmenu(true);
        });
        tierParent.addEventListener('mouseleave', () => {
            clearTimeout(agLyraCloseTimer);
            agLyraCloseTimer = setTimeout(() => toggleAgLyraSubmenu(false), 150);
        });
    }
    menu.querySelectorAll('.ag-mm-item').forEach((item) => {
        if (item === usageBtn || item.closest('.ag-mm-tier-parent')) return;
        item.addEventListener('mouseenter', () => {
            clearTimeout(agUsageCloseTimer);
            clearTimeout(agLyraCloseTimer);
            agUsagePinnedOpen = false;
            toggleAgUsagePopover(false);
            toggleAgLyraSubmenu(false);
        });
    });
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        closeAgModelMenu();
    }
});

async function selectComposerModel(modelId) {
    if (window.__shiroIsBanned) {
        closeAgModelMenu();
        openTosBanModal();
        return;
    }
    const models = getEffectiveModelsList(shiroEntitlementsState);
    const m = models.find(x => x.id === modelId);
    if (!m) {
        closeAgModelMenu();
        showToast('Model tidak dikenal.');
        return;
    }
    const acc = computeModelUiAccess(m, shiroProvidersState, shiroEntitlementsState);
    if (acc.disabled) {
        closeAgModelMenu();
        showToast(acc.reason || `Model ${m.label} sedang dinonaktifkan sementara oleh server.`);
        return;
    }
    if (!acc.available) {
        closeAgModelMenu();
        openModelLockModal(m, acc.reason);
        return;
    }
    try {
        if (isWebShellRuntime()) {
            const res = await fetch('/api/models/switch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: m.raw_path || m.id }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success) {
                if (shiroProvidersState) {
                    shiroProvidersState.active_model_id = data.current_model || m.id;
                }
                renderCommercialModelUI();
                closeAgModelMenu();
                showToast(`Model dipilih: ${data.display_name || m.label}`);
            } else {
                closeAgModelMenu();
                showToast(data.error || 'Gagal mengganti model.');
            }
            return;
        }
        const payload = { active_model_id: m.id };
        if (shiroProvidersState?.active_tier === 'orchestrator' && !isShiroOrchestratorModel(m)) {
            payload.active_tier = 'ultra_high';
            activeLyraTier = 'ultra_high';
            try { localStorage.setItem('shiro_lyra_tier', 'ultra_high'); } catch (_) {}
        }
        const res = await fetch('/api/providers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (res.ok && data.success) {
            if (shiroProvidersState) {
                shiroProvidersState.active_model_id = data.active_model_id || m.id;
                if (payload.active_tier) shiroProvidersState.active_tier = payload.active_tier;
            }
            renderCommercialModelUI();
            if (!Array.isArray(m.variants) || m.variants.length <= 1) {
                closeAgModelMenu();
            } else {
                const freshBtn = document.querySelector(`#ag-model-menu-items [data-model-id="${CSS.escape(m.id)}"]`);
                if (freshBtn) openAgModelVariantFlyout(m.id, freshBtn, false);
            }
            showToast(`Model dipilih: ${m.label}`);
        }
    } catch (e) {
        closeAgModelMenu();
        showToast('Gagal mengganti model: ' + e.message);
    }
}

document.addEventListener('click', (e) => {
    const picker = document.getElementById('ag-model-picker');
    if (picker && !picker.contains(e.target)) {
        closeAgModelMenu();
    }
    const plusWrap = document.getElementById('composer-plus-wrap');
    if (plusWrap && !plusWrap.contains(e.target)) {
        closeComposerPlusMenu();
    }
});

// Close + menu cleanly when attachment buttons inside it are clicked
document.getElementById('upload-doc-btn')?.addEventListener('click', closeComposerPlusMenu);
document.getElementById('upload-image-btn')?.addEventListener('click', closeComposerPlusMenu);
document.getElementById('open-camera-btn')?.addEventListener('click', closeComposerPlusMenu);

let cachedProjectsTreeData = null;
let sidebarTreeFilterText = '';

function formatRelativeAge(tsMs) {
    if (!tsMs) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - Number(tsMs)) / 1000));
    if (diffSec < 60) return 'now';
    const min = Math.floor(diffSec / 60);
    if (min < 60) return `${min}m`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h`;
    const d = Math.floor(hr / 24);
    if (d < 30) return `${d}d`;
    return `${Math.floor(d / 30)}mo`;
}

function toggleSidebarTreeFilter() {
    const wrap = document.getElementById('sidebar-tree-filter-wrap');
    const inp = document.getElementById('sidebar-tree-filter');
    if (!wrap) return;
    const hide = !wrap.classList.contains('hidden');
    wrap.classList.toggle('hidden', hide);
    if (hide) {
        sidebarTreeFilterText = '';
        if (inp) inp.value = '';
        renderProjectsTreeSessions();
    } else if (inp) {
        inp.focus();
    }
}

function filterSidebarProjectsTree(q) {
    sidebarTreeFilterText = String(q || '').trim().toLowerCase();
    renderProjectsTreeSessions();
}

function renderProjectsTreeSessions() {
    const treeEl = document.getElementById('sidebar-projects-tree');
    const pinnedSec = document.getElementById('sidebar-pinned-section');
    const pinnedListEl = document.getElementById('sidebar-pinned-list');
    const standaloneListEl = document.getElementById('sidebar-standalone-list');
    if (!treeEl || !cachedProjectsTreeData) return;
    const projects = cachedProjectsTreeData.projects || [];
    const standaloneRaw = Array.isArray(cachedProjectsTreeData.standalone_sessions) ? cachedProjectsTreeData.standalone_sessions : [];
    const pinnedRaw = Array.isArray(cachedProjectsTreeData.pinned_sessions) ? cachedProjectsTreeData.pinned_sessions : [];
    const activeProjId = cachedProjectsTreeData.active_project_id;
    const activeSessId = activeSessionId || cachedProjectsTreeData.active_session_id;
    const q = sidebarTreeFilterText;

    if (typeof syncProjectContextBadges === 'function') syncProjectContextBadges();

    if (standaloneListEl) {
        const matchedStandalone = q
            ? standaloneRaw.filter(s => (s.title || '').toLowerCase().includes(q))
            : standaloneRaw;
        if (matchedStandalone.length > 0) {
            standaloneListEl.innerHTML = matchedStandalone.map(s => {
                const isAct = s.id === activeSessId;
                const running = isSessionRunning(s.id);
                const hasUnread = !running && unreadDoneSessions.has(s.id) && s.id !== activeSessId;
                const age = formatRelativeAge(s.updated_at || s.created_at);
                const title = s.title || `Chat ${s.id.slice(0, 6)}`;
                const jsTitle = JSON.stringify(title).replace(/'/g, '&#39;');
                const pinTip = s.pinned ? t('unpin_conversation_tooltip') : t('pin_conversation_tooltip');
                const statusIcon = running
                    ? `<span class="ag-conv-run-indicator" title="${escapeHtml(t('session_running_label'))}"><span class="ag-spinner-ring" aria-hidden="true"></span></span>`
                    : (hasUnread
                        ? `<span class="ag-conv-done-dot" title="${escapeHtml(t('session_done_title'))}"></span>`
                        : (s.pinned ? `<i class="ph-fill ph-push-pin ag-conv-pin-icon"></i>` : `<i class="ph ph-chat-circle" style="font-size:13px;opacity:0.65;flex-shrink:0;"></i>`));
                return `
                    <div class="ag-proj-conv-item ag-standalone-item ${isAct ? 'active' : ''} ${running ? 'is-running' : ''} ${hasUnread ? 'is-unread-done' : ''}" role="button" tabindex="0" data-session-id="${escapeHtml(s.id)}" data-project-id="${STANDALONE_PROJECT_ID}" onclick="selectProjectConversation('${STANDALONE_PROJECT_ID}', '${escapeHtml(s.id)}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();selectProjectConversation('${STANDALONE_PROJECT_ID}','${escapeHtml(s.id)}');}">
                        ${statusIcon}
                        <span class="ag-proj-conv-title">${escapeHtml(title)}</span>
                        <div class="ag-proj-conv-meta">
                            <span class="ag-proj-conv-age">${escapeHtml(age)}</span>
                            <div class="ag-proj-conv-actions">
                                <button type="button" class="btn-icon-xs" onclick="event.stopPropagation(); openMoveSessionToProjectMenu(event, '${escapeHtml(s.id)}', '${STANDALONE_PROJECT_ID}')" title="Move to Project"><i class="ph ph-folder-simple-plus"></i></button>
                                <button type="button" class="btn-icon-xs ${s.pinned ? 'is-pinned' : ''}" onclick="event.stopPropagation(); togglePinSessionById('${escapeHtml(s.id)}', '${STANDALONE_PROJECT_ID}')" title="${escapeHtml(pinTip)}"><i class="${s.pinned ? 'ph-fill' : 'ph'} ph-push-pin"></i></button>
                                <button type="button" class="btn-icon-xs btn-danger-hover" onclick='event.stopPropagation(); deleteSessionById("${escapeHtml(s.id)}", ${jsTitle}, "${STANDALONE_PROJECT_ID}")' title="${escapeHtml(t('delete_chat_tooltip'))}"><i class="ph ph-trash"></i></button>
                            </div>
                        </div>
                    </div>
                `;
            }).join('');
        } else {
            standaloneListEl.innerHTML = `<div class="ag-proj-empty" style="padding:4px 8px;">No general conversations</div>`;
        }
    }

    if (pinnedSec && pinnedListEl) {
        const matchedPinned = q
            ? pinnedRaw.filter(s => (s.title || '').toLowerCase().includes(q) || (s.project_name || '').toLowerCase().includes(q))
            : pinnedRaw;
        if (matchedPinned.length > 0) {
            pinnedSec.classList.remove('hidden');
            pinnedListEl.innerHTML = matchedPinned.map(s => {
                const isAct = s.id === activeSessId;
                const running = isSessionRunning(s.id);
                const hasUnread = !running && unreadDoneSessions.has(s.id) && s.id !== activeSessId;
                const age = formatRelativeAge(s.updated_at || s.created_at);
                const title = s.title || `Chat ${s.id.slice(0, 6)}`;
                const pid = s.project_id || '';
                const projName = s.project_name || 'Workspace';
                const jsTitle = JSON.stringify(title).replace(/'/g, '&#39;');
                const statusBadge = running
                    ? `<span class="ag-conv-run-indicator" title="${escapeHtml(t('session_running_label'))}"><span class="ag-spinner-ring" aria-hidden="true"></span></span>`
                    : (hasUnread ? `<span class="ag-conv-done-dot" title="${escapeHtml(t('session_done_title'))}"></span>` : '');
                return `
                    <div class="ag-pinned-item ${isAct ? 'active' : ''} ${running ? 'is-running' : ''} ${hasUnread ? 'is-unread-done' : ''}" role="button" tabindex="0" data-session-id="${escapeHtml(s.id)}" data-project-id="${escapeHtml(pid)}" onclick="selectProjectConversation('${escapeHtml(pid)}', '${escapeHtml(s.id)}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();selectProjectConversation('${escapeHtml(pid)}','${escapeHtml(s.id)}');}">
                        <div class="ag-pinned-item-top">
                            ${statusBadge}
                            <span class="ag-proj-conv-title">${escapeHtml(title)}</span>
                            <div class="ag-proj-conv-meta">
                                <span class="ag-proj-conv-age">${escapeHtml(age)}</span>
                                <div class="ag-proj-conv-actions">
                                    <button type="button" class="btn-icon-xs is-pinned" onclick="event.stopPropagation(); togglePinSessionById('${escapeHtml(s.id)}', '${escapeHtml(pid)}')" title="${escapeHtml(t('unpin_conversation_tooltip'))}"><i class="ph-fill ph-push-pin"></i></button>
                                    <button type="button" class="btn-icon-xs btn-danger-hover" onclick='event.stopPropagation(); deleteSessionById("${escapeHtml(s.id)}", ${jsTitle}, "${escapeHtml(pid)}")' title="${escapeHtml(t('delete_chat_tooltip'))}"><i class="ph ph-trash"></i></button>
                                </div>
                            </div>
                        </div>
                        <div class="ag-pinned-project"><i class="ph ph-folder-simple"></i><span>${escapeHtml(projName)}</span></div>
                    </div>
                `;
            }).join('');
        } else {
            pinnedSec.classList.add('hidden');
            pinnedListEl.innerHTML = '';
        }
    }

    const groupsHtml = projects.map(p => {
        const allSess = Array.isArray(p.sessions) ? p.sessions : [];
        const matchedSess = q
            ? allSess.filter(s => (s.title || '').toLowerCase().includes(q) || (p.name || '').toLowerCase().includes(q))
            : allSess;
        if (q && matchedSess.length === 0 && !(p.name || '').toLowerCase().includes(q)) {
            return '';
        }
        const convHtml = matchedSess.length
            ? matchedSess.map(s => {
                const isAct = s.id === activeSessId;
                const running = isSessionRunning(s.id);
                const hasUnread = !running && unreadDoneSessions.has(s.id) && s.id !== activeSessId;
                const age = formatRelativeAge(s.updated_at || s.created_at);
                const title = s.title || `Chat ${s.id.slice(0, 6)}`;
                const jsTitle = JSON.stringify(title).replace(/'/g, '&#39;');
                const pinTip = s.pinned ? t('unpin_conversation_tooltip') : t('pin_conversation_tooltip');
                const statusIcon = running
                    ? `<span class="ag-conv-run-indicator" title="${escapeHtml(t('session_running_label'))}"><span class="ag-spinner-ring" aria-hidden="true"></span></span>`
                    : (hasUnread
                        ? `<span class="ag-conv-done-dot" title="${escapeHtml(t('session_done_title'))}"></span>`
                        : (s.pinned ? `<i class="ph-fill ph-push-pin ag-conv-pin-icon"></i>` : ''));
                return `
                    <div class="ag-proj-conv-item ${isAct ? 'active' : ''} ${running ? 'is-running' : ''} ${hasUnread ? 'is-unread-done' : ''}" role="button" tabindex="0" data-session-id="${escapeHtml(s.id)}" data-project-id="${escapeHtml(p.id)}" onclick="selectProjectConversation('${escapeHtml(p.id)}', '${escapeHtml(s.id)}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();selectProjectConversation('${escapeHtml(p.id)}','${escapeHtml(s.id)}');}">
                        ${statusIcon}
                        <span class="ag-proj-conv-title">${escapeHtml(title)}</span>
                        <div class="ag-proj-conv-meta">
                            <span class="ag-proj-conv-age">${escapeHtml(age)}</span>
                            <div class="ag-proj-conv-actions">
                                <button type="button" class="btn-icon-xs" onclick="event.stopPropagation(); openMoveSessionToProjectMenu(event, '${escapeHtml(s.id)}', '${escapeHtml(p.id)}')" title="Move to Project / Conversations"><i class="ph ph-folder-simple-plus"></i></button>
                                <button type="button" class="btn-icon-xs ${s.pinned ? 'is-pinned' : ''}" onclick="event.stopPropagation(); togglePinSessionById('${escapeHtml(s.id)}', '${escapeHtml(p.id)}')" title="${escapeHtml(pinTip)}"><i class="${s.pinned ? 'ph-fill' : 'ph'} ph-push-pin"></i></button>
                                <button type="button" class="btn-icon-xs btn-danger-hover" onclick='event.stopPropagation(); deleteSessionById("${escapeHtml(s.id)}", ${jsTitle}, "${escapeHtml(p.id)}")' title="${escapeHtml(t('delete_chat_tooltip'))}"><i class="ph ph-trash"></i></button>
                            </div>
                        </div>
                    </div>
                `;
            }).join('')
            : `<div class="ag-proj-empty">No conversations yet</div>`;

        return `
            <div class="ag-proj-group">
                <div class="ag-proj-row ${p.id === activeProjId ? 'active' : ''}">
                    <button type="button" class="ag-proj-header-btn" onclick="switchActiveProject('${escapeHtml(p.id)}')" title="${escapeHtml(p.path)}">
                        <i class="ph ph-folder-simple"></i>
                        <span class="ag-proj-name">${escapeHtml(p.name)}</span>
                    </button>
                    <div class="ag-proj-actions">
                        <button type="button" class="btn-icon-xs" onclick="createNewChatInProject('${escapeHtml(p.id)}')" title="New Conversation in ${escapeHtml(p.name)}"><i class="ph ph-plus"></i></button>
                        <button type="button" class="btn-icon-xs" onclick="deleteProject('${escapeHtml(p.id)}', '${escapeHtml(p.name)}')" title="Remove Project"><i class="ph ph-trash"></i></button>
                    </div>
                </div>
                <div class="ag-proj-conv-list">${convHtml}</div>
            </div>
        `;
    }).filter(Boolean).join('');

    treeEl.innerHTML = groupsHtml || `<div class="ag-proj-empty" style="padding:10px;">No projects pinned</div>`;
}

async function togglePinSessionById(sessionId, projectId = null) {
    if (!sessionId) return;
    try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/pin`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const data = await res.json();
        if (res.ok && data.success) {
            if (data.tree) {
                cachedProjectsTreeData = data.tree;
                renderProjectsTreeSessions();
            } else {
                loadProjectsTreeSessions();
            }
            if (sessionId === activeSessionId) {
                updateChatMenuPinState(data.pinned);
            }
            showToast(data.pinned ? t('session_pinned_toast') : t('session_unpinned_toast'));
        } else {
            showToast(data.error || 'Failed to update pin');
        }
    } catch (e) {
        showToast('Failed to pin conversation: ' + e.message);
    }
}

async function loadProjectsTreeSessions() {
    try {
        const res = await fetch('/api/projects/tree-sessions');
        if (!res.ok) return;
        cachedProjectsTreeData = await res.json();
        if (Array.isArray(cachedProjectsTreeData.running_sessions)) {
            serverRunningSessions = new Set(
                cachedProjectsTreeData.running_sessions.filter(id => !isSessionRecentlyAborted(id))
            );
        }
        renderProjectsTreeSessions();
    } catch (_) {}
}

async function selectProjectConversation(projectId, sessionId) {
    if (!projectId || !sessionId) return;
    const seq = ++sessionSwitchSeq;
    try {
        const res = await fetch('/api/sessions/select-in-project', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ project_id: projectId, session_id: sessionId })
        });
        const data = await res.json();
        if (seq !== sessionSwitchSeq) return;
        if (res.ok && data.success) {
            if (data.tree) cachedProjectsTreeData = data.tree;
            applyProjectSessionPayload(data);
            await loadProjectsList();
            await loadAgentSettings();
            refreshWorkspaceTree();
            renderProjectsTreeSessions();
            updateSidebarRunningIndicators();
            if (window.innerWidth <= 768 && typeof closeSidebar === 'function') closeSidebar();
        }
    } catch (e) {
        showToast('Failed to open conversation: ' + e.message);
    }
}

async function createNewChatInProject(projectId) {
    if (projectId && cachedProjectsTreeData?.active_project_id !== projectId) {
        await switchActiveProject(projectId);
    }
    await createNewSession(projectId || undefined);
    loadProjectsTreeSessions();
}

async function createNewStandaloneConversation() {
    await createNewSession(STANDALONE_PROJECT_ID);
    loadProjectsTreeSessions();
}

let cachedSshState = {
    active_host_id: null,
    active_host: null,
    saved_hosts: [],
    config_hosts: [],
    ssh_config_path: '~/.ssh/config',
    connected_ids: [],
};

async function loadSshState() {
    try {
        const res = await fetch('/api/ssh/state');
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.success) {
            cachedSshState = data;
            syncComposerEnvBadge();
        }
    } catch (_) {}
}

function getAllSshHostsCombined() {
    const map = new Map();
    for (const h of (cachedSshState.saved_hosts || [])) {
        map.set(h.id, h);
    }
    for (const h of (cachedSshState.config_hosts || [])) {
        if (!map.has(h.id)) map.set(h.id, h);
    }
    return Array.from(map.values());
}

function syncComposerEnvBadge() {
    const pill = document.getElementById('composer-env-pill');
    const icon = document.getElementById('composer-env-icon');
    const label = document.getElementById('composer-env-label');
    const termPrompt = document.querySelector('.rvp-term-prompt');
    const active = cachedSshState?.active_host || null;
    if (active) {
        if (pill) {
            pill.classList.add('is-ssh-active');
            pill.title = `Connected SSH VPS: ${active.username}@${active.host}:${active.port || 22}`;
        }
        if (icon) icon.className = 'ph ph-terminal-window';
        if (label) label.textContent = `SSH: ${active.alias || active.host}`;
        if (termPrompt) termPrompt.textContent = `${active.username}@${active.host}$ `;
    } else {
        if (pill) {
            pill.classList.remove('is-ssh-active');
            pill.title = 'Switch Environment: This Computer or SSH VPS';
        }
        if (icon) icon.className = 'ph ph-desktop';
        if (label) label.textContent = 'This Computer';
        if (termPrompt) termPrompt.textContent = 'PS>';
    }
}

function closeComposerEnvMenu() {
    const menu = document.getElementById('ag-composer-env-menu');
    if (menu) {
        menu.classList.add('hidden');
        menu.innerHTML = '';
    }
}

function renderEnvSshSubmenuHosts(filterText = '') {
    const listEl = document.getElementById('ag-env-ssh-list');
    if (!listEl) return;
    const all = getAllSshHostsCombined();
    const q = String(filterText || '').trim().toLowerCase();
    const filtered = q
        ? all.filter(h => (h.alias || '').toLowerCase().includes(q) || (h.host || '').toLowerCase().includes(q) || (h.username || '').toLowerCase().includes(q))
        : all;

    if (filtered.length === 0) {
        listEl.innerHTML = `<div class="ag-cpm-empty">No hosts in ~/.ssh/config yet</div>`;
        return;
    }
    const activeId = cachedSshState?.active_host_id || null;
    listEl.innerHTML = filtered.map(h => {
        const isAct = h.id === activeId;
        const caps = [];
        if (h.meta?.docker) caps.push('Docker');
        if (h.meta?.wings || h.meta?.hasPterodactylPanel) caps.push('Pterodactyl');
        const sub = caps.length ? ` · ${caps.join(', ')}` : '';
        return `<button type="button" class="ag-cpm-item ${isAct ? 'is-selected' : ''}" onclick="connectSshHostById('${escapeHtml(h.id)}')" title="${escapeHtml(h.username)}@${escapeHtml(h.host)}:${h.port || 22}${escapeHtml(sub)}">
            <i class="ph ph-terminal-window"></i>
            <span class="ag-cpm-item-label">${escapeHtml(h.alias || (h.username + '@' + h.host))}</span>
            ${isAct ? '<i class="ph ph-check"></i>' : ''}
        </button>`;
    }).join('');
}

async function toggleComposerEnvMenu(ev, anchorEl) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    closeComposerProjectMenu();
    closeMoveSessionToProjectMenu();
    const menu = document.getElementById('ag-composer-env-menu');
    if (!menu) return;
    if (!menu.classList.contains('hidden')) {
        closeComposerEnvMenu();
        return;
    }
    const activeSsh = cachedSshState?.active_host || null;

    clearTimeout(window._envSshHideTimer);
    menu.innerHTML = `
        <div class="ag-env-panel">
            <button type="button" class="ag-cpm-item ${!activeSsh ? 'is-selected' : ''}" onmouseenter="scheduleHideEnvSshSubmenu(90)" onclick="disconnectSshHost()">
                <i class="ph ph-desktop"></i>
                <span class="ag-cpm-item-label">This Computer</span>
                ${!activeSsh ? '<i class="ph ph-check"></i>' : ''}
            </button>
            <div class="ag-env-ssh-wrap" id="ag-env-ssh-wrap" onmouseenter="showEnvSshSubmenu()" onmouseleave="scheduleHideEnvSshSubmenu(150)">
                <button type="button" class="ag-cpm-item ${activeSsh ? 'is-selected' : ''}" id="ag-env-ssh-trigger" aria-haspopup="true" aria-expanded="false" onclick="toggleEnvSshSubmenu(event)">
                    <i class="ph ph-terminal-window"></i>
                    <span class="ag-cpm-item-label">SSH Host</span>
                    <i class="ph ph-caret-right" style="font-size:11px;opacity:0.7;"></i>
                </button>
                <div class="ag-env-submenu hidden" id="ag-env-ssh-submenu" onmouseenter="cancelHideEnvSshSubmenu()">
                    <div class="ag-cpm-search-wrap">
                        <i class="ph ph-magnifying-glass"></i>
                        <input type="text" id="ag-env-ssh-search" class="ag-cpm-search-input" placeholder="Search Hosts..." oninput="renderEnvSshSubmenuHosts(this.value)" autocomplete="off">
                    </div>
                    <div class="ag-cpm-list" id="ag-env-ssh-list"></div>
                    <div class="ag-cpm-footer">
                        <button type="button" class="ag-cpm-item" onclick="closeComposerEnvMenu(); openSshHostModal();">
                            <i class="ph ph-plus"></i>
                            <span class="ag-cpm-item-label">Connect to SSH Host...</span>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;
    renderEnvSshSubmenuHosts('');
    menu.classList.remove('hidden');

    const trigger = anchorEl || (ev && ev.currentTarget);
    const rect = trigger ? trigger.getBoundingClientRect() : { left: 260, top: window.innerHeight - 140, bottom: window.innerHeight - 110 };
    const panelW = 215;
    const panelEl = menu.querySelector('.ag-env-panel');
    const menuH = Math.min(240, (panelEl ? panelEl.offsetHeight : menu.offsetHeight) || 88);
    const left = Math.max(8, Math.min(window.innerWidth - panelW - 10, rect.left));
    const top = Math.max(8, rect.top - menuH - 8);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    menu.style.removeProperty('pointer-events');
    const sub = document.getElementById('ag-env-ssh-submenu');
    if (sub) {
        sub.classList.toggle('open-left', left + panelW + 260 > window.innerWidth);
    }
    loadSshState().then(() => {
        if (!menu.classList.contains('hidden')) {
            const searchEl = document.getElementById('ag-env-ssh-search');
            renderEnvSshSubmenuHosts(searchEl ? searchEl.value : '');
        }
    }).catch(() => {});
}

function cancelHideEnvSshSubmenu() {
    clearTimeout(window._envSshHideTimer);
}

function showEnvSshSubmenu() {
    clearTimeout(window._envSshHideTimer);
    const sub = document.getElementById('ag-env-ssh-submenu');
    const trig = document.getElementById('ag-env-ssh-trigger');
    if (sub) sub.classList.remove('hidden');
    if (trig) trig.setAttribute('aria-expanded', 'true');
}

function scheduleHideEnvSshSubmenu(delayMs = 150) {
    clearTimeout(window._envSshHideTimer);
    window._envSshHideTimer = setTimeout(() => {
        const sub = document.getElementById('ag-env-ssh-submenu');
        const trig = document.getElementById('ag-env-ssh-trigger');
        if (sub) sub.classList.add('hidden');
        if (trig) trig.setAttribute('aria-expanded', 'false');
    }, delayMs);
}

function toggleEnvSshSubmenu(ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    clearTimeout(window._envSshHideTimer);
    const sub = document.getElementById('ag-env-ssh-submenu');
    const trig = document.getElementById('ag-env-ssh-trigger');
    if (!sub) return;
    const willOpen = sub.classList.contains('hidden');
    sub.classList.toggle('hidden', !willOpen);
    if (trig) trig.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
}

function renderSshModalHosts() {
    const container = document.getElementById('ag-ssh-modal-hosts');
    const cfgLabel = document.getElementById('ag-ssh-config-path-label');
    if (cfgLabel) {
        const pth = cachedSshState?.ssh_config_path || '';
        const def = cachedSshState?.default_ssh_config_path || '';
        cfgLabel.textContent = (!pth || pth === def) ? '~/.ssh/config (default)' : pth;
    }
    if (!container) return;
    const all = getAllSshHostsCombined();
    if (all.length === 0) {
        container.innerHTML = `<div class="ag-cpm-empty" style="text-align:left;padding:6px 2px;">No hosts in ~/.ssh/config yet. Type one above.</div>`;
        return;
    }
    const activeId = cachedSshState?.active_host_id || null;
    container.innerHTML = all.map(h => {
        const isAct = h.id === activeId;
        const caps = [];
        if (h.meta?.docker) caps.push('Docker');
        if (h.meta?.wings || h.meta?.hasPterodactylPanel) caps.push('Pterodactyl');
        const capStr = caps.length ? ` · ${caps.join(' + ')}` : '';
        return `<div class="ag-ssh-host-row">
            <div class="ag-ssh-host-main" onclick="connectSshHostById('${escapeHtml(h.id)}')">
                <div class="ag-ssh-host-alias">${escapeHtml(h.alias || h.host)} ${isAct ? '<span style="color:#86efac;font-size:11px;">(Connected)</span>' : ''}</div>
                <div class="ag-ssh-host-meta">${escapeHtml(h.username)}@${escapeHtml(h.host)}:${h.port || 22}${escapeHtml(capStr)}</div>
            </div>
            <button type="button" class="ag-ssh-link-btn" onclick="connectSshHostById('${escapeHtml(h.id)}')">Connect</button>
            ${h.source !== 'ssh_config' ? `<button type="button" class="btn-icon-xs btn-danger-hover" onclick="deleteSavedSshHost('${escapeHtml(h.id)}')" title="Remove host"><i class="ph ph-trash"></i></button>` : ''}
        </div>`;
    }).join('');
}

async function openSshHostModal() {
    await loadSshState();
    const bd = document.getElementById('ag-ssh-modal-backdrop');
    const errEl = document.getElementById('ag-ssh-modal-error');
    if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
    renderSshModalHosts();
    if (bd) { bd.classList.remove('hidden'); bd.style.removeProperty('pointer-events'); }
    const inp = document.getElementById('ag-ssh-target-input');
    if (inp) setTimeout(() => inp.focus(), 30);
}

function closeSshHostModal() {
    const bd = document.getElementById('ag-ssh-modal-backdrop');
    if (bd) bd.classList.add('hidden');
}

async function connectSshFromModal() {
    const targetInp = document.getElementById('ag-ssh-target-input');
    const passInp = document.getElementById('ag-ssh-password-input');
    const keyInp = document.getElementById('ag-ssh-key-input');
    const btn = document.getElementById('ag-ssh-connect-btn');
    const errEl = document.getElementById('ag-ssh-modal-error');
    const target = String(targetInp?.value || '').trim();
    if (!target) {
        if (errEl) { errEl.textContent = 'Masukkan host SSH (contoh: root@103.x.x.x:22)'; errEl.classList.remove('hidden'); }
        return;
    }
    if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
    if (btn) { btn.disabled = true; btn.textContent = 'Connecting...'; }
    try {
        const res = await fetch('/api/ssh/connect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                target,
                password: passInp?.value || '',
                privateKeyPath: keyInp?.value || '',
            }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            if (errEl) { errEl.textContent = data.error || 'Gagal terhubung ke VPS SSH.'; errEl.classList.remove('hidden'); }
            return;
        }
        cachedSshState = data;
        syncComposerEnvBadge();
        closeSshHostModal();
        const caps = [data.meta?.docker ? 'Docker' : '', (data.meta?.wings || data.meta?.hasPterodactylPanel) ? 'Pterodactyl' : ''].filter(Boolean).join(', ');
        showToast(`Connected to VPS ${data.active_host?.alias || target}${caps ? ' (' + caps + ')' : ''}`);
    } catch (e) {
        if (errEl) { errEl.textContent = e.message || 'Connection error'; errEl.classList.remove('hidden'); }
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Connect'; }
    }
}

async function connectSshHostById(hostId) {
    closeComposerEnvMenu();
    const errEl = document.getElementById('ag-ssh-modal-error');
    if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
    showToast('Connecting to SSH VPS...');
    try {
        const res = await fetch('/api/ssh/connect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ host_id: hostId }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            openSshHostModal();
            const eBox = document.getElementById('ag-ssh-modal-error');
            if (eBox) { eBox.textContent = data.error || 'Authentication required — masukkan password atau private key.'; eBox.classList.remove('hidden'); }
            return;
        }
        cachedSshState = data;
        syncComposerEnvBadge();
        closeSshHostModal();
        showToast(`Connected to VPS ${data.active_host?.alias || hostId}`);
    } catch (e) {
        showToast('SSH error: ' + e.message);
    }
}

async function disconnectSshHost() {
    closeComposerEnvMenu();
    try {
        const res = await fetch('/api/ssh/disconnect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const data = await res.json();
        if (res.ok && data.success) {
            cachedSshState = data;
            syncComposerEnvBadge();
            showToast('Switched to This Computer (Local PC)');
        }
    } catch (_) {}
}

async function deleteSavedSshHost(hostId) {
    try {
        const res = await fetch(`/api/ssh/hosts/${encodeURIComponent(hostId)}`, { method: 'DELETE' });
        const data = await res.json();
        if (res.ok && data.success) {
            cachedSshState = data;
            syncComposerEnvBadge();
            renderSshModalHosts();
            showToast('Removed SSH host');
        }
    } catch (_) {}
}

async function chooseSshConfigFile() {
    if (!window.shiroDesktop || typeof window.shiroDesktop.selectFile !== 'function') {
        showToast('File picker hanya tersedia di ShiroHaru Desktop.');
        return;
    }
    const picked = await window.shiroDesktop.selectFile({ title: 'Select SSH Config File' });
    if (!picked) return;
    const res = await fetch('/api/ssh/config-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: picked }),
    });
    const data = await res.json();
    if (res.ok && data.success) {
        cachedSshState = data;
        renderSshModalHosts();
        showToast('SSH config loaded');
    }
}

async function chooseSshKeyFile() {
    if (!window.shiroDesktop || typeof window.shiroDesktop.selectFile !== 'function') return;
    const picked = await window.shiroDesktop.selectFile({ title: 'Select SSH Private Key (.pem / id_ed25519 / id_rsa)' });
    const inp = document.getElementById('ag-ssh-key-input');
    if (picked && inp) inp.value = picked;
}

function syncProjectContextBadges() {
    const projects = cachedProjectsTreeData?.projects || [];
    const standaloneRaw = Array.isArray(cachedProjectsTreeData?.standalone_sessions) ? cachedProjectsTreeData.standalone_sessions : [];
    const activeProjId = cachedProjectsTreeData?.active_project_id || null;
    const activeSessId = activeSessionId || cachedProjectsTreeData?.active_session_id || null;

    let isStandalone = standaloneRaw.some(s => s.id === activeSessId);
    if (!isStandalone && activeSessId && Array.isArray(currentSessionsData)) {
        const curMeta = currentSessionsData.find(s => s.id === activeSessId);
        if (curMeta && curMeta.project_id === STANDALONE_PROJECT_ID) isStandalone = true;
    }
    if (!isStandalone && cachedProjectsTreeData?.active_is_standalone && (!activeSessId || activeSessId === cachedProjectsTreeData.active_session_id)) {
        isStandalone = true;
    }

    let activeProj = null;
    if (!isStandalone) {
        if (activeSessId) {
            activeProj = projects.find(p => Array.isArray(p.sessions) && p.sessions.some(s => s.id === activeSessId)) || null;
        }
        if (!activeProj && activeProjId) {
            activeProj = projects.find(p => p.id === activeProjId) || null;
        }
        if (!activeProj) isStandalone = true;
    }

    const label = isStandalone ? 'No Project' : (activeProj?.name || 'No Project');

    const headerName = document.getElementById('active-project-name');
    const headerIcon = document.getElementById('active-project-icon');
    if (headerName) headerName.textContent = label;
    if (headerIcon) headerIcon.className = isStandalone ? 'ph ph-desktop' : 'ph ph-folder-simple';

    const compName = document.getElementById('composer-project-name');
    const compIcon = document.getElementById('composer-project-icon');
    const compPill = document.getElementById('composer-project-pill');
    if (compName) compName.textContent = label;
    if (compIcon) compIcon.className = isStandalone ? 'ph ph-folder-simple-dashed' : 'ph ph-folder-simple';
    if (compPill) compPill.classList.toggle('is-no-project', isStandalone);
}

function closeComposerProjectMenu() {
    const menu = document.getElementById('ag-composer-project-menu');
    if (menu) {
        menu.classList.add('hidden');
        menu.innerHTML = '';
    }
}

function renderComposerProjectMenuItems(filterText = '') {
    const listEl = document.getElementById('ag-cpm-list');
    if (!listEl) return;
    const projects = cachedProjectsTreeData?.projects || [];
    const standaloneRaw = Array.isArray(cachedProjectsTreeData?.standalone_sessions) ? cachedProjectsTreeData.standalone_sessions : [];
    const activeSessId = activeSessionId || cachedProjectsTreeData?.active_session_id || null;
    const isStandalone = standaloneRaw.some(s => s.id === activeSessId) || Boolean(cachedProjectsTreeData?.active_is_standalone);
    const activeProjId = isStandalone ? null : (
        (projects.find(p => Array.isArray(p.sessions) && p.sessions.some(s => s.id === activeSessId))?.id)
        || cachedProjectsTreeData?.active_project_id
        || null
    );
    const q = String(filterText || '').trim().toLowerCase();
    const filtered = q
        ? projects.filter(p => (p.name || '').toLowerCase().includes(q) || (p.path || '').toLowerCase().includes(q))
        : projects;

    if (filtered.length === 0) {
        listEl.innerHTML = `<div class="ag-cpm-empty">No projects found</div>`;
        return;
    }
    listEl.innerHTML = filtered.map(p => {
        const sel = p.id === activeProjId;
        return `<button type="button" class="ag-cpm-item ${sel ? 'is-selected' : ''}" onclick="selectComposerProject('${escapeHtml(p.id)}')" title="${escapeHtml(p.path)}">
            <i class="ph ph-folder-simple"></i>
            <span class="ag-cpm-item-label">${escapeHtml(p.name)}</span>
            ${sel ? '<i class="ph ph-check"></i>' : ''}
        </button>`;
    }).join('');
}

function toggleComposerProjectMenu(ev, anchorEl) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    closeMoveSessionToProjectMenu();
    const menu = document.getElementById('ag-composer-project-menu');
    if (!menu) return;
    if (!menu.classList.contains('hidden')) {
        closeComposerProjectMenu();
        closeComposerEnvMenu();
        closeSshHostModal();
        return;
    }
    const standaloneRaw = Array.isArray(cachedProjectsTreeData?.standalone_sessions) ? cachedProjectsTreeData.standalone_sessions : [];
    const activeSessId = activeSessionId || cachedProjectsTreeData?.active_session_id || null;
    const isStandalone = standaloneRaw.some(s => s.id === activeSessId) || Boolean(cachedProjectsTreeData?.active_is_standalone);

    menu.innerHTML = `
        <div class="ag-cpm-search-wrap">
            <i class="ph ph-magnifying-glass"></i>
            <input type="text" id="ag-cpm-search-input" class="ag-cpm-search-input" placeholder="Search Projects" oninput="renderComposerProjectMenuItems(this.value)" autocomplete="off">
        </div>
        <div class="ag-cpm-list" id="ag-cpm-list"></div>
        <div class="ag-cpm-footer">
            <button type="button" class="ag-cpm-item" onclick="closeComposerProjectMenu(); promptAddProject();">
                <i class="ph ph-folder-plus"></i>
                <span class="ag-cpm-item-label">New Project</span>
            </button>
            <button type="button" class="ag-cpm-item ${isStandalone ? 'is-selected' : ''}" onclick="selectComposerProject('${STANDALONE_PROJECT_ID}')">
                <i class="ph ph-folder-simple-dashed"></i>
                <span class="ag-cpm-item-label">No Project</span>
                ${isStandalone ? '<i class="ph ph-check"></i>' : ''}
            </button>
        </div>
    `;
    renderComposerProjectMenuItems('');
    menu.classList.remove('hidden');

    const trigger = anchorEl || (ev && ev.currentTarget);
    const rect = trigger ? trigger.getBoundingClientRect() : { left: 260, top: window.innerHeight - 140, bottom: window.innerHeight - 110 };
    const menuW = 256;
    const menuH = Math.min(340, menu.offsetHeight || 280);
    const left = Math.max(8, Math.min(window.innerWidth - menuW - 10, rect.left));
    const openUpward = rect.top > window.innerHeight * 0.45;
    const top = openUpward
        ? Math.max(8, rect.top - menuH - 8)
        : Math.min(window.innerHeight - menuH - 10, rect.bottom + 6);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    const searchInp = document.getElementById('ag-cpm-search-input');
    if (searchInp) setTimeout(() => searchInp.focus(), 20);
}

async function selectComposerProject(targetProjectId) {
    closeComposerProjectMenu();
    const destId = targetProjectId || STANDALONE_PROJECT_ID;
    if (activeSessionId) {
        await moveSessionToProject(activeSessionId, destId);
    } else if (destId === STANDALONE_PROJECT_ID) {
        await createNewSession(STANDALONE_PROJECT_ID);
    } else {
        await switchActiveProject(destId);
    }
    syncProjectContextBadges();
}

function closeMoveSessionToProjectMenu() {
    const pop = document.getElementById('ag-move-project-popover');
    if (pop) {
        pop.classList.add('hidden');
        pop.innerHTML = '';
    }
}

function openMoveSessionToProjectMenu(ev, sessionId, currentProjectId) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const pop = document.getElementById('ag-move-project-popover');
    if (!pop || !sessionId) return;
    const projects = cachedProjectsTreeData?.projects || [];
    const isStandalone = currentProjectId === STANDALONE_PROJECT_ID;

    const itemsHtml = [
        `<div class="ag-move-project-title">Move conversation to</div>`,
        `<button type="button" class="ag-move-project-item ${isStandalone ? 'is-current' : ''}" onclick="moveSessionToProject('${escapeHtml(sessionId)}', '${STANDALONE_PROJECT_ID}')">
            <i class="ph ph-chat-circle"></i>
            <span>Conversations (No Project)</span>
            ${isStandalone ? '<i class="ph ph-check"></i>' : ''}
        </button>`,
        projects.length ? `<div class="ag-move-project-sep"></div>` : '',
        ...projects.map(p => {
            const isCur = p.id === currentProjectId;
            return `<button type="button" class="ag-move-project-item ${isCur ? 'is-current' : ''}" onclick="moveSessionToProject('${escapeHtml(sessionId)}', '${escapeHtml(p.id)}')" title="${escapeHtml(p.path)}">
                <i class="ph ph-folder-simple"></i>
                <span>${escapeHtml(p.name)}</span>
                ${isCur ? '<i class="ph ph-check"></i>' : ''}
            </button>`;
        }),
    ].join('');

    pop.innerHTML = itemsHtml;
    pop.classList.remove('hidden');

    const rect = ev && ev.currentTarget ? ev.currentTarget.getBoundingClientRect() : { left: 160, bottom: 160 };
    const popW = 230;
    const popH = Math.min(320, pop.offsetHeight || 180);
    const left = Math.max(8, Math.min(window.innerWidth - popW - 10, rect.left));
    const top = Math.max(8, Math.min(window.innerHeight - popH - 10, rect.bottom + 6));
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
}

async function moveSessionToProject(sessionId, targetProjectId) {
    closeMoveSessionToProjectMenu();
    if (!sessionId) return;
    try {
        const res = await fetch('/api/sessions/move-to-project', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: sessionId, project_id: targetProjectId || STANDALONE_PROJECT_ID }),
        });
        const data = await res.json();
        if (res.ok && data.success) {
            if (data.tree) cachedProjectsTreeData = data.tree;
            applyProjectSessionPayload(data);
            await loadProjectsList();
            await loadAgentSettings();
            refreshWorkspaceTree();
            renderProjectsTreeSessions();
            updateSidebarRunningIndicators();
            const destLabel = data.is_standalone ? 'Conversations' : (data.active_project?.name || 'Project');
            showToast(`Moved conversation to ${destLabel}`);
        } else {
            showToast(data.error || 'Failed to move conversation');
        }
    } catch (e) {
        showToast('Failed to move conversation: ' + e.message);
    }
}

document.addEventListener('click', (ev) => {
    const pop = document.getElementById('ag-move-project-popover');
    if (pop && !pop.classList.contains('hidden') && !pop.contains(ev.target)) {
        closeMoveSessionToProjectMenu();
    }
    const cpm = document.getElementById('ag-composer-project-menu');
    if (cpm && !cpm.classList.contains('hidden') && !cpm.contains(ev.target)) {
        closeComposerProjectMenu();
    }
    const envM = document.getElementById('ag-composer-env-menu');
    if (envM && !envM.classList.contains('hidden') && !envM.contains(ev.target)) {
        closeComposerEnvMenu();
    }
});
document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
        closeMoveSessionToProjectMenu();
        closeComposerProjectMenu();
        closeComposerEnvMenu();
    }
});

// --- Multi-Project Workspace Manager (With Delete Button) ---
async function loadProjectsList() {
    try {
        const res = await fetch('/api/projects');
        if (!res.ok) return;
        const data = await res.json();
        const projects = data.projects || [];
        const activeId = data.active_project_id;
        const activeProj = projects.find(p => p.id === activeId) || projects[0];

        if (typeof syncProjectContextBadges === 'function') syncProjectContextBadges();

        loadProjectsTreeSessions();

        const sidebarList = document.getElementById('sidebar-projects-list');
        if (sidebarList) {
            sidebarList.innerHTML = projects.length
                ? projects.map(p => `
                    <div class="sidebar-project-row ${p.id === activeId ? 'active' : ''}">
                        <button type="button" class="sidebar-project-item ${p.id === activeId ? 'active' : ''}" onclick="switchActiveProject('${escapeHtml(p.id)}')" title="${escapeHtml(p.path)}">
                            <i class="ph ph-folder-simple"></i>
                            <span class="sidebar-project-name">${escapeHtml(p.name)}</span>
                        </button>
                        <button type="button" class="sidebar-project-delete" onclick="deleteProject('${escapeHtml(p.id)}', '${escapeHtml(p.name)}')" title="Remove Project">
                            <i class="ph ph-trash"></i>
                        </button>
                    </div>
                `).join('')
                : `<div class="session-empty" style="padding:6px 10px;">No projects pinned</div>`;
        }

        const settingsList = document.getElementById('settings-projects-nav');
        if (settingsList) {
            settingsList.innerHTML = projects.map(p => `
                <div class="ag-settings-proj-row ${p.id === activeId ? 'active' : ''}">
                    <button type="button" class="ag-settings-proj-btn ${p.id === activeId ? 'active' : ''}" onclick="switchActiveProject('${escapeHtml(p.id)}')" title="${escapeHtml(p.path)}">
                        <i class="ph ph-folder-simple"></i>
                        <span>${escapeHtml(p.name)}</span>
                    </button>
                    <button type="button" class="ag-settings-proj-del" onclick="deleteProject('${escapeHtml(p.id)}', '${escapeHtml(p.name)}')" title="Remove Project">
                        <i class="ph ph-trash"></i>
                    </button>
                </div>
            `).join('');
        }
    } catch (e) {
        console.warn('Error loading projects:', e);
    }
}

function applyProjectSessionPayload(data) {
    if (!data || !Array.isArray(data.sessions)) return;
    detachAllRunDOMRefs();
    showTyping(false);
    if (data.active_session_id) activeSessionId = data.active_session_id;
    unreadDoneSessions.delete(activeSessionId);
    dismissSessionDoneNotifications(activeSessionId);
    if (typeof renderMessagesList === 'function') renderMessagesList(data.messages || []);
    const runningIds = Array.isArray(data.running_sessions) ? data.running_sessions : Array.from(sessionRuns.keys());
    if (typeof applySessionsListUI === 'function') applySessionsListUI(data.sessions, runningIds, activeSessionId);
    if (typeof syncActiveSessionUI === 'function') syncActiveSessionUI();
    if (typeof refreshChangedFilesBar === 'function') refreshChangedFilesBar(activeSessionId);
    if (typeof refreshBrainState === 'function') refreshBrainState(activeSessionId);
}

async function deleteProject(projectId, projectName) {
    if (!projectId) return;
    const confirmed = await showConfirmDialog({
        title: currentLang === 'en' ? 'Delete project?' : 'Hapus project?',
        subtitle: projectName || projectId,
        message: currentLang === 'en'
            ? `Remove "${projectName || projectId}" from ShiroHaru? Your project files on disk stay intact, but workspace configuration and project session links will be removed.`
            : `Hapus "${projectName || projectId}" dari ShiroHaru? File kode di disk tidak dihapus, namun konfigurasi workspace project ini akan dihapus dan membutuhkan persetujuan Anda.`,
        confirmText: currentLang === 'en' ? 'Delete Project' : 'Hapus Project',
        cancelText: t('cancel'),
        isDanger: true,
        icon: 'ph-folder-minus'
    });
    if (!confirmed) return;
    try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}?confirmed=true`, {
            method: 'DELETE',
            headers: { 'x-shiro-confirmed': 'true', 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmed: true })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
            applyProjectSessionPayload(data);
            await loadProjectsList();
            await loadAgentSettings();
            refreshWorkspaceTree();
            showToast(`Removed project: ${projectName || projectId}`);
        }
    } catch (e) {
        showToast('Failed to remove project: ' + e.message);
    }
}

async function clearAllSessionsConfirm() {
    const ok = await showConfirmDialog({
        title: currentLang === 'en' ? 'Delete all conversations?' : 'Hapus semua percakapan?',
        subtitle: currentLang === 'en' ? 'Clear conversation history' : 'Bersihkan riwayat sesi',
        message: currentLang === 'en' ? 'All conversations in the active account will be permanently deleted.' : 'Seluruh percakapan di akun aktif akan dihapus permanen.',
        confirmText: currentLang === 'en' ? 'Delete All' : 'Hapus Semua',
        cancelText: t('cancel'),
        isDanger: true,
        icon: 'ph-trash'
    });
    if (!ok) return;
    try {
        const res = await fetch('/api/sessions/clear-all', { method: 'POST' });
        const data = await res.json();
        if (res.ok && data.success) {
            activeSessionId = data.active_session_id;
            renderMessagesList([]);
            applySessionsListUI(data.sessions || [], [], activeSessionId);
            showToast(currentLang === 'en' ? 'All conversations deleted' : 'Semua percakapan telah dihapus');
        }
    } catch (e) {
        showToast('Error: ' + e.message);
    }
}

async function promptAddProject() {
    let chosenPath = '';
    if (window.shiroDesktop && typeof window.shiroDesktop.selectFolder === 'function') {
        chosenPath = await window.shiroDesktop.selectFolder();
    } else {
        chosenPath = window.prompt('Enter full folder path (e.g., D:\\Projects\\MyApp):', '');
    }
    if (!chosenPath || !chosenPath.trim()) return;
    try {
        const res = await fetch('/api/projects/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: chosenPath.trim() })
        });
        const data = await res.json();
        if (res.ok && data.success) {
            applyProjectSessionPayload(data);
            loadProjectsList();
            loadAgentSettings();
            refreshWorkspaceTree();
            showToast(`Active project: ${data.active_project.name}`);
        } else {
            showToast(data.error || 'Failed to open project folder');
        }
    } catch (e) {
        showToast('Error opening project: ' + e.message);
    }
}

async function browseAgentWorkspace() {
    if (window.shiroDesktop && typeof window.shiroDesktop.selectFolder === 'function') {
        const picked = await window.shiroDesktop.selectFolder();
        if (picked) {
            const wsInput = document.getElementById('agent-workspace-input');
            if (wsInput) wsInput.value = picked;
            const res = await fetch('/api/projects/add', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: picked })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success) applyProjectSessionPayload(data);
            loadProjectsList();
            refreshWorkspaceTree();
        }
    } else {
        promptAddProject();
    }
}

async function switchActiveProject(projectId) {
    try {
        const res = await fetch('/api/projects/switch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ project_id: projectId })
        });
        const data = await res.json();
        if (res.ok && data.success) {
            applyProjectSessionPayload(data);
            loadProjectsList();
            loadAgentSettings();
            refreshWorkspaceTree();
            showToast(`Active project: ${data.active_project.name}`);
        }
    } catch (e) {
        showToast('Failed to switch project');
    }
}

// --- Global & Workspace Skills List ---
async function loadSkillsList() {
    const box = document.getElementById('settings-skills-list');
    if (!box) return;
    try {
        const res = await fetch('/api/skills');
        const data = await res.json();
        cachedSkillsList = data.skills || [];
        if (!cachedSkillsList.length) {
            box.innerHTML = '<div class="ag-row-desc">No skills found in ~/.shiroharu/skills or ~/.agents/skills.</div>';
            return;
        }
        box.innerHTML = cachedSkillsList.map(sk => `
            <div class="ag-skill-card">
                <div class="ag-skill-head">
                    <span class="ag-skill-name">/${escapeHtml(sk.name)}</span>
                    <span class="ag-skill-scope">${escapeHtml(sk.scope)}</span>
                </div>
                <div class="ag-skill-desc">${escapeHtml(sk.description || '')}</div>
            </div>
        `).join('');
    } catch (e) {
        box.innerHTML = '<div class="ag-row-desc">Failed to load skills list.</div>';
    }
}

// --- Automations Manager ---
async function loadAutomationsList() {
    const box = document.getElementById('automations-list');
    if (!box) return;
    try {
        const res = await fetch('/api/automations');
        const data = await res.json();
        const items = data.automations || [];
        if (!items.length) {
            box.innerHTML = '<div class="ag-row-desc">No automations scheduled yet. Create one above to run background agent checks automatically.</div>';
            return;
        }
        box.innerHTML = items.map(it => `
            <div class="automation-card">
                <div class="automation-card-head">
                    <div>
                        <div class="automation-card-title">${escapeHtml(it.name)}</div>
                        <div class="automation-card-meta">Every ${it.interval_minutes}m · Status: ${escapeHtml(it.last_status || 'idle')} ${it.last_run_at ? '· Last: ' + new Date(it.last_run_at).toLocaleTimeString() : ''}</div>
                    </div>
                    <label class="shiro-switch">
                        <input type="checkbox" ${it.enabled ? 'checked' : ''} onchange="toggleAutomationEnabled('${escapeHtml(it.id)}', this.checked)">
                        <span class="shiro-slider"></span>
                    </label>
                </div>
                <div class="ag-row-desc">${escapeHtml(it.prompt || '')}</div>
                <div class="ag-btn-row">
                    <button type="button" class="btn-secondary btn-sm" onclick="runAutomationNow('${escapeHtml(it.id)}', this)">Run Now</button>
                    <button type="button" class="btn-secondary btn-sm" onclick="deleteAutomationTask('${escapeHtml(it.id)}')">Delete</button>
                </div>
            </div>
        `).join('');
    } catch (_) {}
}

async function createAutomationTask() {
    const name = document.getElementById('auto-name-input')?.value.trim() || 'Scheduled Task';
    const interval = parseInt(document.getElementById('auto-interval-input')?.value || '60', 10);
    const prompt = document.getElementById('auto-prompt-input')?.value.trim() || '';
    if (!prompt) { showToast('Enter an instruction for the automation'); return; }
    const res = await fetch('/api/automations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, interval_minutes: interval, prompt })
    });
    if (res.ok) {
        document.getElementById('auto-name-input').value = '';
        document.getElementById('auto-prompt-input').value = '';
        loadAutomationsList();
        showToast('Automation created');
    }
}

async function toggleAutomationEnabled(id, enabled) {
    await fetch(`/api/automations/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: Boolean(enabled) })
    });
    loadAutomationsList();
}

async function runAutomationNow(id, btn) {
    if (btn) { btn.disabled = true; btn.textContent = 'Running...'; }
    try {
        await fetch(`/api/automations/${encodeURIComponent(id)}/run`, { method: 'POST' });
        await loadAutomationsList();
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Run Now'; }
    }
}

async function deleteAutomationTask(id) {
    await fetch(`/api/automations/${encodeURIComponent(id)}`, { method: 'DELETE' });
    loadAutomationsList();
}

// --- Extended Agent Capabilities Preferences ---
window.nativeOsNotificationsEnabled = true;

async function loadAgentPrefs() {
    try {
        const res = await fetch('/api/agent/prefs');
        if (!res.ok) return;
        const p = await res.json();
        const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = v !== false; };
        setChk('pref-auto-verify', p.auto_verify_self_heal);
        setChk('pref-auto-snapshots', p.auto_file_snapshots);
        setChk('pref-auto-compact', p.auto_compact_context);
        setChk('pref-deep-index', p.deep_workspace_index);
        setChk('pref-auto-artifacts', p.auto_open_artifacts);
        setChk('pref-native-notifs', p.native_os_notifications);
        window.nativeOsNotificationsEnabled = p.native_os_notifications !== false;
        const tmEl = document.getElementById('pref-term-timeout');
        if (tmEl && p.terminal_timeout_sec) tmEl.value = p.terminal_timeout_sec;
    } catch (_) {}
}

async function saveAgentPrefs() {
    const getChk = (id) => Boolean(document.getElementById(id)?.checked);
    window.nativeOsNotificationsEnabled = getChk('pref-native-notifs');
    const payload = {
        auto_verify_self_heal: getChk('pref-auto-verify'),
        auto_file_snapshots: getChk('pref-auto-snapshots'),
        auto_compact_context: getChk('pref-auto-compact'),
        deep_workspace_index: getChk('pref-deep-index'),
        auto_open_artifacts: getChk('pref-auto-artifacts'),
        native_os_notifications: window.nativeOsNotificationsEnabled,
        terminal_timeout_sec: parseInt(document.getElementById('pref-term-timeout')?.value || '120', 10)
    };
    await fetch('/api/agent/prefs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
}

// --- Frameless Titlebar Menus, Theme Quick Toggle & Right View Panel ---
function closeTitleMenus() {
    document.querySelectorAll('.dt-menu-dropdown').forEach(d => d.classList.add('hidden'));
    document.querySelectorAll('.dt-menu-btn').forEach(b => b.classList.remove('is-open'));
}

function initTitlebarMenus() {
    document.querySelectorAll('.dt-menu-btn').forEach(btn => {
        btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const menuId = 'dt-menu-' + btn.dataset.menu;
            const drop = document.getElementById(menuId);
            const wasOpen = drop && !drop.classList.contains('hidden');
            closeTitleMenus();
            if (drop && !wasOpen) {
                drop.classList.remove('hidden');
                btn.classList.add('is-open');
            }
        });
    });
    document.addEventListener('click', closeTitleMenus);

    if (window.shiroDesktop && typeof window.shiroDesktop.onMaximizeChange === 'function') {
        window.shiroDesktop.onMaximizeChange((isMax) => {
            const btn = document.getElementById('dt-max-btn');
            if (btn) btn.innerHTML = `<i class="ph ${isMax ? 'ph-browsers' : 'ph-square'}"></i>`;
        });
    }

    if (window.shiroDesktop && typeof window.shiroDesktop.onUpdateStatus === 'function') {
        window.shiroDesktop.onUpdateStatus(renderDesktopUpdatePill);
    }
    if (window.shiroDesktop && typeof window.shiroDesktop.getUpdateStatus === 'function') {
        window.shiroDesktop.getUpdateStatus().then(renderDesktopUpdatePill).catch(() => {});
    }
}

let latestDesktopUpdateState = null;

function renderDesktopUpdatePill(state) {
    latestDesktopUpdateState = state || null;
    const pill = document.getElementById('dt-update-pill');
    const iconEl = document.getElementById('dt-update-pill-icon');
    const labelEl = document.getElementById('dt-update-pill-label');
    if (!pill || !iconEl || !labelEl) return;

    const status = String(state?.status || 'idle');
    pill.classList.remove('is-ready', 'is-downloading');
    pill.disabled = false;

    if (status === 'ready') {
        pill.classList.remove('hidden');
        pill.classList.add('is-ready');
        iconEl.className = 'ph ph-arrow-circle-up';
        labelEl.textContent = 'Restart to Update';
        pill.title = `Update v${state?.latestVersion || ''} siap dipasang — klik untuk restart otomatis`;
    } else if (status === 'downloading') {
        pill.classList.remove('hidden');
        pill.classList.add('is-downloading');
        iconEl.className = 'ph ph-circle-notch ph-spin';
        const pct = Number(state?.progress || 0);
        labelEl.textContent = pct > 0 ? `Updating ${pct}%` : 'Downloading Update...';
        pill.title = `Mengunduh pembaruan v${state?.latestVersion || ''}...`;
    } else if (status === 'installing') {
        pill.classList.remove('hidden');
        pill.classList.add('is-downloading');
        pill.disabled = true;
        iconEl.className = 'ph ph-circle-notch ph-spin';
        labelEl.textContent = 'Installing Update...';
        pill.title = 'Memasang pembaruan dan me-restart ShiroHaru...';
    } else {
        pill.classList.add('hidden');
    }
}

async function handleUpdatePillClick() {
    const status = String(latestDesktopUpdateState?.status || '');
    if (status !== 'ready') return;
    if (!window.shiroDesktop || typeof window.shiroDesktop.installUpdateAndRestart !== 'function') return;
    showToast('Memasang pembaruan terbaru dan me-restart ShiroHaru...', 4000);
    try {
        const res = await window.shiroDesktop.installUpdateAndRestart();
        if (res && res.ok === false) {
            showToast(res.error || 'Gagal menjalankan installer pembaruan.', 4500);
        }
    } catch (err) {
        showToast(err?.message || 'Gagal menjalankan pembaruan.', 4500);
    }
}

async function manualCheckForUpdates() {
    if (!window.shiroDesktop || typeof window.shiroDesktop.checkForUpdates !== 'function') {
        showToast('Fitur cek update tersedia di aplikasi desktop ShiroHaru.', 3000);
        return;
    }
    showToast('Memeriksa rilis terbaru di GitHub...', 2500);
    try {
        const st = await window.shiroDesktop.checkForUpdates();
        renderDesktopUpdatePill(st);
        if (st?.status === 'ready') {
            showToast(`Update v${st.latestVersion} siap — klik "Restart to Update" di pojok kiri atas.`, 5000);
        } else if (st?.status === 'downloading') {
            showToast(`Mengunduh update v${st.latestVersion}...`, 4000);
        } else if (st?.status === 'up_to_date') {
            showToast(`ShiroHaru sudah menggunakan versi terbaru (v${st.currentVersion || ''}).`, 3500);
        } else if (st?.status === 'error') {
            showToast(st.error || 'Gagal memeriksa pembaruan.', 4000);
        }
    } catch (err) {
        showToast(err?.message || 'Gagal memeriksa pembaruan.', 4000);
    }
}

function toggleLightDarkPreset() {
    if (!window.ShiroTheme) return;
    const isLight = window.ShiroTheme.isLightActive();
    const cur = window.ShiroTheme.get();
    window.ShiroTheme.set({ ...cur, preset: isLight ? 'default' : 'shiro' });
    const ic = document.getElementById('dt-theme-icon');
    if (ic) ic.className = isLight ? 'ph ph-moon' : 'ph ph-sun';
    const wic = document.getElementById('web-theme-icon');
    if (wic) wic.className = isLight ? 'ph ph-moon' : 'ph ph-sun';
}

function toggleSidebarDesktop() {
    const sb = document.getElementById('chat-sidebar');
    if (sb) sb.classList.toggle('collapsed');
}

let alwaysOnTopState = false;
async function toggleAlwaysOnTopDesktop() {
    alwaysOnTopState = !alwaysOnTopState;
    if (window.shiroDesktop && typeof window.shiroDesktop.windowAlwaysOnTop === 'function') {
        await window.shiroDesktop.windowAlwaysOnTop(alwaysOnTopState);
    }
    showToast(`Always on Top: ${alwaysOnTopState ? 'ON' : 'OFF'}`);
}

let currentPreviewData = null;
let previewRawMode = false;
let currentChangedFilesPayload = { files: [], total_added: 0, total_removed: 0 };
let cachedBgTasks = [];

function toggleAgentCardCollapse(toggleEl) {
    const card = toggleEl?.closest('.antigravity-plan-card');
    if (!card) return;
    card.dataset.userToggled = '1';
    card.classList.toggle('is-collapsed');
}

function openFileOrCopyPill(btnEl, ev) {
    const target = btnEl?.getAttribute('data-copy') || '';
    if (!target) return;
    if (ev && (ev.ctrlKey || ev.altKey)) {
        copyInlineSymbol(btnEl);
        return;
    }
    if (typeof openFileInInspector === 'function') {
        openFileInInspector(target);
    } else {
        copyInlineSymbol(btnEl);
    }
}

function renderPlanVerificationCard(planReady) {
    if (!planReady || !chatMessages) return;
    const card = document.createElement('div');
    card.className = 'ag-plan-verify-card';
    const stepsHtml = Array.isArray(planReady.steps) && planReady.steps.length
        ? `<ol class="ag-plan-verify-steps">${planReady.steps.map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ol>`
        : '';
    const fileChip = planReady.plan_file
        ? `<button type="button" class="md-file-pill" data-copy="${escapeHtml(planReady.plan_file)}" onclick="openFileOrCopyPill(this, event)"><i class="ph ph-file-text"></i><span>${escapeHtml(planReady.plan_file.split(/[\\/]/).pop())}</span></button>`
        : '';
    card.innerHTML = `
        <div class="ag-plan-verify-head">
            <span class="ag-plan-verify-title"><i class="ph ph-list-checks"></i> ${escapeHtml(planReady.title || 'Implementation Plan')}</span>
            ${fileChip}
        </div>
        ${planReady.summary ? `<div class="ag-plan-verify-summary">${escapeHtml(planReady.summary)}</div>` : ''}
        ${stepsHtml}
        <div class="ag-plan-verify-actions">
            <button type="button" class="btn-primary btn-sm" onclick="proceedAgentPlan(this)"><i class="ph ph-play"></i> Proceed</button>
            <button type="button" class="btn-secondary btn-sm" onclick="reviseAgentPlan()"><i class="ph ph-pencil-simple"></i> Revise</button>
        </div>
    `;
    chatMessages.appendChild(card);
    scrollToBottom(true);
}

function proceedAgentPlan(btnEl) {
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<i class="ph ph-check"></i> Proceeding...';
    }
    if (!userInput) return;
    userInput.value = 'Proceed and execute the approved plan step by step.';
    adjustInputHeight();
    sendMessage();
}

function reviseAgentPlan() {
    if (!userInput) return;
    userInput.value = 'Revise the plan: ';
    adjustInputHeight();
    userInput.focus();
}

let changedFilesDismissedByUser = false;

function dismissChangedFilesBar() {
    changedFilesDismissedByUser = true;
    document.getElementById('ag-changed-files-bar')?.classList.add('hidden');
}

function renderChangedFilesBar(payload) {
    const prevCount = (currentChangedFilesPayload.files || []).length;
    currentChangedFilesPayload = payload || { files: [], total_added: 0, total_removed: 0 };
    const count = (currentChangedFilesPayload.files || []).length;
    if (count > prevCount || count === 0) {
        changedFilesDismissedByUser = false;
    }
    const bar = document.getElementById('ag-changed-files-bar');
    const sumEl = document.getElementById('ag-cf-summary');
    const addEl = document.getElementById('ag-cf-add');
    const delEl = document.getElementById('ag-cf-del');
    if (bar) bar.classList.toggle('hidden', count === 0 || changedFilesDismissedByUser);
    if (sumEl) {
        sumEl.textContent = count === 1
            ? (currentLang === 'id' ? '1 file diubah' : '1 file changed')
            : (currentLang === 'id' ? `${count} file diubah` : `${count} files changed`);
    }
    if (addEl) addEl.textContent = `+${currentChangedFilesPayload.total_added || 0}`;
    if (delEl) delEl.textContent = `-${currentChangedFilesPayload.total_removed || 0}`;

    const reviewPane = document.getElementById('rvp-pane-review');
    if (reviewPane && reviewPane.classList.contains('active')) {
        renderChangedFilesReviewList();
    }
}

async function refreshChangedFilesBar(sessionId) {
    const sid = sessionId || activeSessionId;
    if (!sid) {
        renderChangedFilesBar({ files: [], total_added: 0, total_removed: 0 });
        return;
    }
    try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/changes`);
        if (res.ok) {
            renderChangedFilesBar(await res.json());
        }
    } catch (_) {}
}

async function refreshChangedFilesReview() {
    await refreshChangedFilesBar(activeSessionId);
    renderChangedFilesReviewList();
}

function renderChangedFilesReviewList() {
    const summaryEl = document.getElementById('rvp-review-summary');
    const listEl = document.getElementById('rvp-review-files');
    const diffEl = document.getElementById('rvp-review-diff');
    if (!listEl || !diffEl) return;
    const files = currentChangedFilesPayload.files || [];
    if (summaryEl) {
        summaryEl.textContent = files.length
            ? `${files.length} files changed (+${currentChangedFilesPayload.total_added || 0} -${currentChangedFilesPayload.total_removed || 0})`
            : 'No changed files in this session';
    }
    if (!files.length) {
        listEl.innerHTML = '';
        diffEl.innerHTML = '<div class="ag-row-desc" style="padding:12px;">No file edits recorded in the active session yet.</div>';
        return;
    }
    listEl.innerHTML = files.map((f, idx) => `
        <button type="button" class="rvp-review-file-btn ${idx === 0 ? 'active' : ''}" data-rpath="${escapeHtml(f.path)}" onclick="selectReviewFile(this, '${escapeHtml(f.path.replace(/\\/g, '\\\\'))}')">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(f.relPath || f.path)}</span>
            <span style="flex-shrink:0;display:inline-flex;gap:6px;"><span class="ag-cf-add">+${f.added || 0}</span><span class="ag-cf-del">-${f.removed || 0}</span></span>
        </button>
    `).join('');
    renderReviewDiffForFile(files[0].path);
}

function selectReviewFile(btnEl, filePath) {
    document.querySelectorAll('.rvp-review-file-btn').forEach(b => b.classList.remove('active'));
    if (btnEl) btnEl.classList.add('active');
    renderReviewDiffForFile(filePath);
}

function renderReviewDiffForFile(filePath) {
    const diffEl = document.getElementById('rvp-review-diff');
    if (!diffEl) return;
    const f = (currentChangedFilesPayload.files || []).find(x => x.path === filePath);
    if (!f) {
        diffEl.innerHTML = '';
        return;
    }
    const oldLines = String(f.oldContent || '').split(/\r?\n/);
    const newLines = String(f.newContent || '').split(/\r?\n/);
    const out = [];
    if (!f.oldContent) {
        newLines.slice(0, 400).forEach(l => out.push(`<div class="rvp-diff-line is-add">+ ${escapeHtml(l)}</div>`));
    } else {
        const oldSet = new Set(oldLines);
        const newSet = new Set(newLines);
        oldLines.slice(0, 250).forEach(l => {
            if (!newSet.has(l)) out.push(`<div class="rvp-diff-line is-del">- ${escapeHtml(l)}</div>`);
        });
        newLines.slice(0, 350).forEach(l => {
            if (!oldSet.has(l)) out.push(`<div class="rvp-diff-line is-add">+ ${escapeHtml(l)}</div>`);
            else out.push(`<div class="rvp-diff-line">  ${escapeHtml(l)}</div>`);
        });
    }
    diffEl.innerHTML = `
        <div class="rvp-folder-header" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span>${escapeHtml(f.path)}</span>
            <button type="button" class="btn-secondary btn-xs" onclick="openFileInInspector('${escapeHtml(f.path.replace(/\\/g, '\\\\'))}')">Open</button>
        </div>
        ${out.join('') || '<div class="rvp-diff-line">No textual line difference.</div>'}
    `;
}

function toggleRightViewPanel(forceState) {
    const panel = document.getElementById('right-view-panel');
    const resizer = document.getElementById('right-panel-resizer');
    const btn = document.getElementById('dt-view-toggle-btn');
    if (!panel) return;
    const show = forceState !== undefined ? Boolean(forceState) : panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !show);
    if (resizer) resizer.classList.toggle('hidden', !show);
    if (btn) btn.classList.toggle('active', show);
    if (show) {
        if (typeof clampLayoutPanels === 'function') clampLayoutPanels();
        refreshWorkspaceTree();
    }
}

function toggleRightPanelExpand() {
    const panel = document.getElementById('right-view-panel');
    const icon = document.getElementById('rvp-expand-icon');
    if (!panel) return;
    const isExp = panel.classList.toggle('is-expanded');
    if (isExp) {
        const curW = Math.round(panel.getBoundingClientRect().width || 500);
        panel.dataset.prevWidth = String(curW);
        panel.style.width = `${getMaxRightPanelWidth()}px`;
    } else {
        const prevW = parseInt(panel.dataset.prevWidth || '500', 10);
        const maxW = getMaxRightPanelWidth();
        const nextW = Math.min(maxW, Math.max(MIN_RIGHT_PANEL_PX, Number.isNaN(prevW) ? 500 : prevW));
        panel.style.width = `${nextW}px`;
    }
    if (icon) icon.className = isExp ? 'ph ph-arrows-in-simple' : 'ph ph-arrows-out-simple';
}

function openRightViewTab(tabName) {
    toggleRightViewPanel(true);
    document.querySelectorAll('.rvp-tab').forEach(b => b.classList.toggle('active', b.dataset.rvpTab === tabName));
    document.querySelectorAll('.rvp-pane').forEach(p => p.classList.remove('active'));
    const pane = document.getElementById(`rvp-pane-${tabName}`);
    if (pane) pane.classList.add('active');
    if (tabName === 'explorer') refreshWorkspaceTree();
    if (tabName === 'browser' && typeof initBrowserTabs === 'function') initBrowserTabs();
    if (tabName === 'review') refreshChangedFilesReview();
    if (tabName === 'hub') {
        loadBackgroundTasks();
        refreshBrainState(activeSessionId);
    }
}

async function refreshWorkspaceTree() {
    const list = document.getElementById('rvp-tree-list');
    const pathEl = document.getElementById('rvp-ws-path');
    if (!list) return;
    try {
        const res = await fetch('/api/workspace/tree?depth=2');
        const data = await res.json();
        if (pathEl) pathEl.textContent = data.workspace_root || 'Workspace';
        const renderNodes = (nodes, depth = 0) => nodes.map(n => {
            const pad = 8 + depth * 14;
            const escPath = escapeHtml(n.path.replace(/\\/g, '\\\\'));
            if (n.type === 'folder') {
                return `
                    <div class="rvp-tree-folder">
                        <button type="button" class="rvp-tree-item" style="padding-left:${pad}px;" onclick="openFileInInspector('${escPath}')" title="${escapeHtml(n.path)}"><i class="ph ph-folder-simple"></i><span>${escapeHtml(n.name)}</span></button>
                        ${n.children ? renderNodes(n.children, depth + 1) : ''}
                    </div>
                `;
            }
            return `<button type="button" class="rvp-tree-item" style="padding-left:${pad}px;" onclick="openFileInInspector('${escPath}')" title="${escapeHtml(n.path)}"><i class="ph ph-file-code"></i><span>${escapeHtml(n.name)}</span></button>`;
        }).join('');
        list.innerHTML = renderNodes(data.tree || []);
    } catch (_) {}
}

async function openFileInInspector(filePath) {
    try {
        const res = await fetch(`/api/workspace/file?path=${encodeURIComponent(filePath)}`);
        const data = await res.json();
        if (!res.ok || !data.success) {
            showToast(data.error || `File not found: ${filePath}`);
            return;
        }
        currentPreviewData = data;
        previewRawMode = false;
        renderInspectorPreviewStage();
        openRightViewTab('preview');
    } catch (e) {
        showToast('Error opening preview: ' + e.message);
    }
}

function renderInspectorPreviewStage() {
    const data = currentPreviewData;
    if (!data) return;
    const nameEl = document.getElementById('rvp-preview-filename');
    const codeWrap = document.getElementById('rvp-preview-code-wrap');
    const codeEl = document.getElementById('rvp-preview-code');
    const richEl = document.getElementById('rvp-preview-rich');
    const modeBtn = document.getElementById('rvp-preview-mode-btn');

    if (nameEl) {
        nameEl.textContent = data.path;
        nameEl.title = `Directory: ${data.dirPath || data.path}`;
    }

    const canToggleRaw = data.kind === 'markdown' || data.kind === 'html' || data.kind === 'csv';
    if (modeBtn) {
        modeBtn.classList.toggle('hidden', !canToggleRaw);
        modeBtn.textContent = previewRawMode ? 'Rendered' : 'Source';
    }

    if (data.kind === 'folder') {
        codeWrap?.classList.add('hidden');
        if (richEl) {
            richEl.classList.remove('hidden');
            const rows = (data.entries || []).map(ent => {
                const esc = escapeHtml(ent.path.replace(/\\/g, '\\\\'));
                const icon = ent.type === 'folder' ? 'ph-folder-simple' : 'ph-file';
                const sz = ent.type === 'folder' ? 'Folder' : `${Math.max(1, Math.round((ent.size || 0) / 1024))} KB`;
                return `<button type="button" class="rvp-folder-row" onclick="openFileInInspector('${esc}')"><span><i class="ph ${icon}"></i> ${escapeHtml(ent.name)}</span><span style="color:var(--text-muted);font-size:11px;">${sz}</span></button>`;
            }).join('');
            richEl.innerHTML = `<div class="rvp-folder-header">Directory: ${escapeHtml(data.dirPath || data.path)}</div>${rows || '<div class="ag-row-desc">Folder is empty.</div>'}`;
        }
        return;
    }

    if (data.kind === 'image') {
        codeWrap?.classList.add('hidden');
        if (richEl) {
            richEl.classList.remove('hidden');
            richEl.innerHTML = `<div class="rvp-folder-header">${escapeHtml(data.dirPath || '')}</div><img class="rvp-media-frame" src="${escapeHtml(data.rawUrl)}" alt="${escapeHtml(data.name)}">`;
        }
        return;
    }
    if (data.kind === 'video') {
        codeWrap?.classList.add('hidden');
        if (richEl) {
            richEl.classList.remove('hidden');
            richEl.innerHTML = `<div class="rvp-folder-header">${escapeHtml(data.dirPath || '')}</div><video class="rvp-media-frame" controls src="${escapeHtml(data.rawUrl)}"></video>`;
        }
        return;
    }
    if (data.kind === 'audio') {
        codeWrap?.classList.add('hidden');
        if (richEl) {
            richEl.classList.remove('hidden');
            richEl.innerHTML = `<div class="rvp-folder-header">${escapeHtml(data.dirPath || '')}</div><audio controls style="width:100%;" src="${escapeHtml(data.rawUrl)}"></audio>`;
        }
        return;
    }
    if (data.kind === 'pdf') {
        codeWrap?.classList.add('hidden');
        if (richEl) {
            richEl.classList.remove('hidden');
            richEl.innerHTML = `<div class="rvp-folder-header">${escapeHtml(data.dirPath || '')}</div><iframe class="rvp-pdf-frame" src="${escapeHtml(data.rawUrl)}" title="${escapeHtml(data.name)}"></iframe>`;
        }
        return;
    }
    if (data.kind === 'docx') {
        codeWrap?.classList.add('hidden');
        if (richEl) {
            richEl.classList.remove('hidden');
            richEl.innerHTML = `<div class="rvp-folder-header">DOCX Document · ${escapeHtml(data.dirPath || '')}</div><div style="white-space:pre-wrap;line-height:1.6;font-size:13px;">${escapeHtml(data.content || '')}</div>`;
        }
        return;
    }

    if (!previewRawMode && data.kind === 'markdown') {
        codeWrap?.classList.add('hidden');
        if (richEl) {
            richEl.classList.remove('hidden');
            const rendered = typeof renderMarkdownSafe === 'function' ? renderMarkdownSafe(data.content || '') : `<pre>${escapeHtml(data.content || '')}</pre>`;
            richEl.innerHTML = `<div class="rvp-folder-header">${escapeHtml(data.dirPath || '')}</div><div class="markdown-body">${rendered}</div>`;
        }
        return;
    }
    if (!previewRawMode && data.kind === 'html') {
        codeWrap?.classList.add('hidden');
        if (richEl) {
            richEl.classList.remove('hidden');
            richEl.innerHTML = `<div class="rvp-folder-header">${escapeHtml(data.dirPath || '')}</div><iframe class="rvp-html-frame" src="${escapeHtml(data.rawUrl)}" sandbox="allow-scripts allow-same-origin"></iframe>`;
        }
        return;
    }
    if (!previewRawMode && data.kind === 'csv') {
        codeWrap?.classList.add('hidden');
        if (richEl) {
            richEl.classList.remove('hidden');
            const sep = data.ext === '.tsv' ? '\t' : ',';
            const rows = String(data.content || '').split(/\r?\n/).filter(Boolean).slice(0, 120);
            const tableRows = rows.map((r, rIdx) => {
                const tag = rIdx === 0 ? 'th' : 'td';
                return `<tr>${r.split(sep).map(c => `<${tag}>${escapeHtml(c)}</${tag}>`).join('')}</tr>`;
            }).join('');
            richEl.innerHTML = `<div class="rvp-folder-header">${escapeHtml(data.dirPath || '')}</div><table class="rvp-csv-table">${tableRows}</table>`;
        }
        return;
    }

    richEl?.classList.add('hidden');
    codeWrap?.classList.remove('hidden');
    if (codeEl) codeEl.textContent = data.content || '';
}

function togglePreviewRichRaw() {
    previewRawMode = !previewRawMode;
    renderInspectorPreviewStage();
}

function copyCurrentPreviewPath(isWorkspaceOnly) {
    const p = isWorkspaceOnly
        ? (document.getElementById('rvp-ws-path')?.textContent || '')
        : (currentPreviewData?.path || '');
    if (!p) return;
    navigator.clipboard?.writeText(p).then(() => showToast(`Copied: ${p}`)).catch(() => {});
}

function revealWorkspaceDir() {
    const p = document.getElementById('rvp-ws-path')?.textContent || '';
    if (p && window.shiroDesktop?.revealInExplorer) window.shiroDesktop.revealInExplorer(p);
}

function revealCurrentPreviewPath() {
    const p = currentPreviewData?.path || '';
    if (p && window.shiroDesktop?.revealInExplorer) window.shiroDesktop.revealInExplorer(p);
}

function openCurrentPreviewExternal() {
    const p = currentPreviewData?.path || '';
    if (p && window.shiroDesktop?.openPath) window.shiroDesktop.openPath(p);
}

// --- Hub & Background Tasks ---
async function loadBackgroundTasks() {
    try {
        const res = await fetch('/api/tasks/background');
        if (res.ok) {
            const data = await res.json();
            renderBackgroundTasksList(data.tasks || []);
        }
    } catch (_) {}
}

function renderBackgroundTasksList(tasks, filterText = '') {
    if (Array.isArray(tasks)) cachedBgTasks = tasks;
    const listEl = document.getElementById('rvp-bg-tasks-list');
    const countEl = document.getElementById('rvp-bg-count');
    const q = String(filterText || document.getElementById('rvp-hub-input')?.value || '').trim().toLowerCase();
    const filtered = cachedBgTasks.filter(t => !q || String(t.title || '').toLowerCase().includes(q) || String(t.detail || '').toLowerCase().includes(q));
    if (countEl) countEl.textContent = String(filtered.length);
    if (!listEl) return;
    if (!filtered.length) {
        listEl.innerHTML = '<div class="ag-row-desc" style="padding:8px;">No background tasks recorded yet.</div>';
        return;
    }
    listEl.innerHTML = filtered.slice(0, 30).map(t => {
        const isRunning = t.status === 'running';
        const pidTxt = t.pid ? `PID ${escapeHtml(String(t.pid))}` : '';
        return `
        <div class="rvp-bg-item">
            <div class="rvp-bg-item-top">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(t.title || 'Task')}</span>
                <span class="rvp-bg-status is-${escapeHtml(t.status || 'done')}">${escapeHtml(t.status || 'done')}</span>
            </div>
            ${t.detail ? `<div style="font-size:11px;color:var(--text-muted);margin-top:3px;">${escapeHtml(t.detail)}</div>` : ''}
            ${(isRunning || pidTxt) ? `
            <div class="rvp-bg-meta-row">
                <span style="font-size:10.5px;color:var(--text-muted);">${pidTxt || escapeHtml(t.kind || 'task')}</span>
                ${isRunning ? `<button type="button" class="rvp-bg-cancel-btn" onclick="cancelBackgroundTask('${escapeHtml(t.id)}', this)"><i class="ph ph-stop-circle"></i> Cancel Task</button>` : ''}
            </div>` : ''}
        </div>`;
    }).join('');
}

async function cancelBackgroundTask(taskId, btnEl = null) {
    if (!taskId) return;
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<i class="ph ph-spinner"></i> Stopping...';
    }
    try {
        const res = await fetch(`/api/tasks/background/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' });
        const data = await res.json();
        if (Array.isArray(data.tasks)) {
            renderBackgroundTasksList(data.tasks);
        } else {
            await loadBackgroundTasks();
        }
        if (data.success) {
            showToast('Task dihentikan paksa.');
        } else {
            showToast(data.error || 'Gagal menghentikan task.');
        }
    } catch (err) {
        showToast('Gagal menghentikan task: ' + err.message);
    }
}

function filterRvpHubTasks(val) {
    renderBackgroundTasksList(cachedBgTasks, val);
}

function handleRvpHubEnter() {
    const val = (document.getElementById('rvp-hub-input')?.value || '').trim();
    if (!val) return;
    if (/^https?:\/\//i.test(val) || /^[a-z0-9\-]+\.[a-z]{2,}/i.test(val) || /^(?:localhost|127\.0\.0\.1):\d+/i.test(val)) {
        const isLocal = /^(?:localhost|127\.0\.0\.1)(?:[:/]|$)/i.test(val);
        const url = /^https?:\/\//i.test(val) ? val : `${isLocal ? 'http' : 'https'}://${val}`;
        openRightViewTab('browser');
        navigateEmbeddedBrowser(url);
    } else {
        openRightViewTab('explorer');
    }
}

let shiroCursorHideTimer = null;
let shiroCursorHighlightTimer = null;
let shiroCursorAnimFrame = null;
const shiroCursorPos = { x: 48, y: 48, initialized: false };

function showShiroTargetHighlight(rect, durationMs = 950) {
    const box = document.getElementById('shiro-cursor-target-box');
    const stage = document.getElementById('rvp-webview-stage');
    if (!box || !stage) return;
    if (shiroCursorHighlightTimer) {
        clearTimeout(shiroCursorHighlightTimer);
        shiroCursorHighlightTimer = null;
    }
    if (!rect || !Number.isFinite(Number(rect.w)) || Number(rect.w) < 4) {
        box.classList.remove('is-visible');
        return;
    }
    const maxW = stage.clientWidth || 640;
    const maxH = stage.clientHeight || 480;
    const pad = 3;
    const left = Math.max(2, Math.min(maxW - 10, Math.round(rect.left - pad)));
    const top = Math.max(2, Math.min(maxH - 10, Math.round(rect.top - pad)));
    const w = Math.max(12, Math.min(maxW - left - 2, Math.round(rect.w + pad * 2)));
    const h = Math.max(12, Math.min(maxH - top - 2, Math.round(rect.h + pad * 2)));
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    box.classList.add('is-visible');
    if (durationMs > 0) {
        shiroCursorHighlightTimer = setTimeout(() => {
            box.classList.remove('is-visible');
        }, durationMs);
    }
}

function triggerShiroCursorClickFx(cx, cy) {
    const cursor = document.getElementById('shiro-virtual-cursor');
    const ripple = document.getElementById('shiro-cursor-ripple');
    if (cursor) {
        cursor.classList.add('is-clicking');
        setTimeout(() => cursor.classList.remove('is-clicking'), 170);
    }
    if (ripple) {
        ripple.style.left = `${cx}px`;
        ripple.style.top = `${cy}px`;
        ripple.classList.remove('is-active');
        void ripple.offsetWidth;
        ripple.classList.add('is-active');
    }
}

function setShiroCursorTransform(cursor, x, y) {
    cursor.style.transform = `translate3d(${(x - 2).toFixed(2)}px, ${(y - 2).toFixed(2)}px, 0)`;
}

function moveShiroVirtualCursor(x, y, _unusedLabel = 'Shiro', triggerClick = false) {
    return glideShiroCursorTo(x, y, {
        durationMs: 380,
        click: Boolean(triggerClick),
    });
}

function glideShiroCursorTo(targetX, targetY, opts = {}) {
    const { durationMs = 420, click = false, highlightRect = null } = opts;
    const stage = document.getElementById('rvp-webview-stage');
    const cursor = document.getElementById('shiro-virtual-cursor');
    const labelEl = document.getElementById('shiro-virtual-cursor-label');
    if (!stage || !cursor) return Promise.resolve();
    if (shiroCursorHideTimer) {
        clearTimeout(shiroCursorHideTimer);
        shiroCursorHideTimer = null;
    }
    if (shiroCursorAnimFrame) {
        cancelAnimationFrame(shiroCursorAnimFrame);
        shiroCursorAnimFrame = null;
    }
    if (labelEl) labelEl.textContent = 'Shiro';
    const maxX = Math.max(20, (stage.clientWidth || 640) - 24);
    const maxY = Math.max(20, (stage.clientHeight || 480) - 24);
    const endX = Math.max(8, Math.min(maxX, Number(targetX) || maxX * 0.5));
    const endY = Math.max(8, Math.min(maxY, Number(targetY) || maxY * 0.35));
    const startX = shiroCursorPos.initialized ? shiroCursorPos.x : maxX * 0.18;
    const startY = shiroCursorPos.initialized ? shiroCursorPos.y : maxY * 0.18;

    const dx = endX - startX;
    const dy = endY - startY;
    const dist = Math.hypot(dx, dy);

    if (!shiroCursorPos.initialized) {
        setShiroCursorTransform(cursor, startX, startY);
        shiroCursorPos.x = startX;
        shiroCursorPos.y = startY;
        shiroCursorPos.initialized = true;
    }
    cursor.classList.add('is-visible');

    if (dist < 2) {
        setShiroCursorTransform(cursor, endX, endY);
        shiroCursorPos.x = endX;
        shiroCursorPos.y = endY;
        if (highlightRect) showShiroTargetHighlight(highlightRect, click ? 900 : 650);
        if (click) {
            return new Promise((resolve) => {
                setTimeout(() => {
                    triggerShiroCursorClickFx(Math.round(endX), Math.round(endY));
                    resolve();
                }, 70);
            });
        }
        return Promise.resolve();
    }

    // Smooth human-like Cubic Bezier path with natural gentle curve
    const perpX = -dy / dist;
    const perpY = dx / dist;
    const curveDir = dx >= 0 ? 1 : -1;
    const bend = Math.min(72, Math.max(14, dist * 0.18)) * curveDir;
    const c1x = Math.max(8, Math.min(maxX, startX + dx * 0.32 + perpX * bend * 0.85));
    const c1y = Math.max(8, Math.min(maxY, startY + dy * 0.32 + perpY * bend * 0.85));
    const c2x = Math.max(8, Math.min(maxX, startX + dx * 0.72 + perpX * bend * 0.45));
    const c2y = Math.max(8, Math.min(maxY, startY + dy * 0.72 + perpY * bend * 0.45));

    const dur = Math.max(260, Math.min(860, Math.round(durationMs + dist * 0.34)));

    return new Promise((resolve) => {
        const t0 = performance.now();
        const step = (now) => {
            const rawT = Math.min(1, (now - t0) / dur);
            // Smooth easeInOutQuart for natural acceleration & soft landing
            const t = rawT < 0.5
                ? 8 * rawT * rawT * rawT * rawT
                : 1 - Math.pow(-2 * rawT + 2, 4) / 2;
            const omt = 1 - t;
            const omt2 = omt * omt;
            const omt3 = omt2 * omt;
            const t2 = t * t;
            const t3 = t2 * t;
            const x = omt3 * startX + 3 * omt2 * t * c1x + 3 * omt * t2 * c2x + t3 * endX;
            const y = omt3 * startY + 3 * omt2 * t * c1y + 3 * omt * t2 * c2y + t3 * endY;

            setShiroCursorTransform(cursor, x, y);
            shiroCursorPos.x = x;
            shiroCursorPos.y = y;
            shiroCursorPos.initialized = true;

            if (rawT < 1) {
                shiroCursorAnimFrame = requestAnimationFrame(step);
            } else {
                shiroCursorAnimFrame = null;
                setShiroCursorTransform(cursor, endX, endY);
                shiroCursorPos.x = endX;
                shiroCursorPos.y = endY;
                if (highlightRect) showShiroTargetHighlight(highlightRect, click ? 950 : 650);
                if (click) {
                    setTimeout(() => {
                        triggerShiroCursorClickFx(Math.round(endX), Math.round(endY));
                        resolve();
                    }, 85);
                } else {
                    resolve();
                }
            }
        };
        shiroCursorAnimFrame = requestAnimationFrame(step);
    });
}

async function performShiroAutonomousScan(elements = []) {
    const stage = document.getElementById('rvp-webview-stage');
    if (!stage) return;
    const w = stage.clientWidth || 640;
    const h = stage.clientHeight || 480;
    const list = Array.isArray(elements) ? elements.filter(e => Number.isFinite(e.x) && Number.isFinite(e.y) && e.y > 24 && e.y < h - 24) : [];
    const primary = list.find(e => e.tag === 'input' || e.tag === 'textarea') || list[0] || null;
    if (primary) {
        await glideShiroCursorTo(primary.x, primary.y, {
            durationMs: 440,
            click: false,
            highlightRect: {
                left: primary.x - (primary.w || 64) / 2,
                top: primary.y - (primary.h || 28) / 2,
                w: primary.w || 64,
                h: primary.h || 28,
            },
        });
    } else {
        await glideShiroCursorTo(Math.round(w * 0.46), Math.round(h * 0.30), { durationMs: 420, click: false });
    }
}

function scheduleHideShiroVirtualCursor(delayMs = 4500) {
    if (shiroCursorHideTimer) clearTimeout(shiroCursorHideTimer);
    shiroCursorHideTimer = setTimeout(() => {
        const cursor = document.getElementById('shiro-virtual-cursor');
        const box = document.getElementById('shiro-cursor-target-box');
        if (cursor) cursor.classList.remove('is-visible');
        if (box) box.classList.remove('is-visible');
    }, delayMs);
}

let browserTabs = [];
let activeBrowserTabId = null;
let browserTabSeq = 1;

function normalizeBrowserTargetUrl(rawUrl) {
    let url = String(rawUrl || '').trim();
    if (!url) return 'https://www.google.com';
    if (!/^https?:\/\//i.test(url)) {
        const isLocal = /^(?:localhost|127\.0\.0\.1)(?:[:/]|$)/i.test(url);
        if (isLocal) {
            url = `http://${url}`;
        } else if (url.includes('.') && !url.includes(' ')) {
            url = `https://${url}`;
        } else {
            url = `https://www.google.com/search?q=${encodeURIComponent(url)}`;
        }
    }
    return url;
}

function getShortTabLabel(title, url) {
    const t = String(title || '').trim();
    if (t && !/^https?:\/\//i.test(t)) return t.slice(0, 28);
    try {
        const u = new URL(url);
        return (u.host || 'New Tab').slice(0, 28);
    } catch (_) {
        return 'New Tab';
    }
}

function wireWebviewEvents(tabObj) {
    const wv = tabObj.webviewEl;
    if (!wv || wv._shiroTabWired) return;
    wv._shiroTabWired = true;
    const syncBar = () => {
        if (activeBrowserTabId === tabObj.id) {
            const urlInp = document.getElementById('rvp-browser-url');
            if (urlInp && tabObj.url) urlInp.value = tabObj.url;
        }
        renderBrowserTabsBar();
    };
    wv.addEventListener('dom-ready', () => {
        tabObj.domReady = true;
        try {
            const u = wv.getURL ? wv.getURL() : tabObj.url;
            if (u) tabObj.url = u;
            const tt = wv.getTitle ? wv.getTitle() : '';
            if (tt) tabObj.title = tt;
        } catch (_) {}
        syncBar();
    });
    wv.addEventListener('did-navigate', (e) => {
        if (e && e.url) tabObj.url = e.url;
        syncBar();
    });
    wv.addEventListener('did-navigate-in-page', (e) => {
        if (e && e.url) tabObj.url = e.url;
        syncBar();
    });
    wv.addEventListener('page-title-updated', (e) => {
        if (e && e.title) tabObj.title = e.title;
        renderBrowserTabsBar();
    });
}

function initBrowserTabs() {
    if (browserTabs.length > 0) return browserTabs;
    const initialWv = document.getElementById('ag-chrome-webview');
    if (initialWv) {
        const initUrl = initialWv.getAttribute('src') || 'https://www.google.com';
        const tabObj = {
            id: `btab_${browserTabSeq++}`,
            title: getShortTabLabel('', initUrl),
            url: initUrl,
            webviewEl: initialWv,
            domReady: false,
        };
        initialWv.dataset.btabId = tabObj.id;
        wireWebviewEvents(tabObj);
        browserTabs.push(tabObj);
        activeBrowserTabId = tabObj.id;
        renderBrowserTabsBar();
    }
    return browserTabs;
}

function renderBrowserTabsBar() {
    const listEl = document.getElementById('rvp-browser-tabs-list');
    if (!listEl) return;
    listEl.innerHTML = browserTabs.map((tab, idx) => {
        const isActive = tab.id === activeBrowserTabId;
        const label = getShortTabLabel(tab.title, tab.url);
        return `
            <div class="rvp-btab ${isActive ? 'active' : ''}" role="tab" aria-selected="${isActive}" onclick="switchBrowserTab('${escapeHtml(tab.id)}')" title="${escapeHtml(tab.title || tab.url || 'Tab ' + (idx + 1))}">
                <i class="ph ph-globe" style="font-size:12px;flex-shrink:0;opacity:0.75;"></i>
                <span class="rvp-btab-title">${escapeHtml(label)}</span>
                <button type="button" class="rvp-btab-close" onclick="event.stopPropagation(); closeBrowserTab('${escapeHtml(tab.id)}')" title="Close tab" aria-label="Close tab"><i class="ph ph-x"></i></button>
            </div>
        `;
    }).join('');
}

const MAX_BROWSER_TABS = 6;

function isLikelyAdPopupUrl(targetUrl, sourceUrl = '') {
    try {
        const u = new URL(targetUrl);
        const host = u.hostname.toLowerCase();
        const adPattern = /(qq\d{2,4}|bet\d*|slot\d*|casino|judol|gacor|doubleclick|googlesyndication|popads|popcash|propellerads|adsterra|exoclick|clickadu|juicyads|trafficjunky|hilltopads|mgid|taboola|outbrain|adnxs|acscdn|monetag|onclickalgo|syndication|shorte\.st|adf\.ly|ouo\.io)/i;
        if (adPattern.test(host) || adPattern.test(u.pathname)) return true;
        if (sourceUrl) {
            const srcU = new URL(sourceUrl);
            const srcHost = srcU.hostname.toLowerCase().replace(/^www\./, '');
            const dstHost = host.replace(/^www\./, '');
            if (srcHost && dstHost && srcHost !== dstHost && !dstHost.endsWith('.' + srcHost) && !srcHost.endsWith('.' + dstHost)) {
                // Cross-domain popup from anime/streaming sites is almost always an ad redirect
                const streamingSource = /(otakudesu|samehadaku|kusonime|oploverz|anoboy|kuramanime|nontonanime|animeindo|komikcast|shinigami|mangadex|bstation|vidio)/i;
                if (streamingSource.test(srcHost)) return true;
            }
        }
        return false;
    } catch (_) {
        return true;
    }
}

let lastWebviewOpenUrlTs = 0;
if (window.shiroDesktop && typeof window.shiroDesktop.onWebviewOpenUrl === 'function' && !window._shiroWebviewOpenWired) {
    window._shiroWebviewOpenWired = true;
    window.shiroDesktop.onWebviewOpenUrl(({ url, sourceUrl }) => {
        const targetUrl = String(url || '').trim();
        if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return;
        const now = Date.now();
        if (now - lastWebviewOpenUrlTs < 650) return;
        if (isLikelyAdPopupUrl(targetUrl, sourceUrl)) {
            console.log('[Shiro Browser] Blocked popup/ad URL:', targetUrl);
            return;
        }
        lastWebviewOpenUrlTs = now;
        // Navigate in current active tab instead of spamming new tabs/windows
        navigateEmbeddedBrowser(targetUrl);
    });
}

function createBrowserTab(initialUrl = 'https://www.google.com', activate = true) {
    initBrowserTabs();
    const stage = document.getElementById('rvp-webview-stage');
    if (!stage) return null;
    const url = normalizeBrowserTargetUrl(initialUrl);
    // Deduplicate: if exact same URL is already open, switch to it instead of spamming tabs
    const existingSame = browserTabs.find(t => String(t.url || '').replace(/\/+$/, '') === url.replace(/\/+$/, ''));
    if (existingSame) {
        if (activate) switchBrowserTab(existingSame.id);
        return existingSame;
    }
    // Cap max open tabs: recycle oldest inactive tab instead of growing unboundedly
    if (browserTabs.length >= MAX_BROWSER_TABS) {
        const victim = browserTabs.find(t => t.id !== activeBrowserTabId) || browserTabs[0];
        if (victim) {
            victim.url = url;
            victim.title = getShortTabLabel('', url);
            if (victim.webviewEl) {
                try {
                    if (victim.domReady && typeof victim.webviewEl.loadURL === 'function') victim.webviewEl.loadURL(url);
                    else victim.webviewEl.src = url;
                } catch (_) {
                    victim.webviewEl.src = url;
                }
            }
            if (activate) switchBrowserTab(victim.id);
            else renderBrowserTabsBar();
            return victim;
        }
    }
    const wv = document.createElement('webview');
    wv.className = 'ag-chrome-webview is-hidden-tab';
    wv.setAttribute('partition', 'persist:shiroharu-browser');
    wv.src = url;
    const overlay = document.getElementById('shiro-cursor-overlay');
    if (overlay && overlay.parentElement === stage) {
        stage.insertBefore(wv, overlay);
    } else {
        stage.appendChild(wv);
    }
    const tabObj = {
        id: `btab_${browserTabSeq++}`,
        title: getShortTabLabel('', url),
        url,
        webviewEl: wv,
        domReady: false,
    };
    wv.dataset.btabId = tabObj.id;
    wireWebviewEvents(tabObj);
    browserTabs.push(tabObj);
    if (activate || !activeBrowserTabId) {
        switchBrowserTab(tabObj.id);
    } else {
        renderBrowserTabsBar();
    }
    return tabObj;
}

function switchBrowserTab(tabId) {
    initBrowserTabs();
    const target = browserTabs.find(t => t.id === tabId) || browserTabs[0];
    if (!target) return null;
    activeBrowserTabId = target.id;
    for (const t of browserTabs) {
        if (t.webviewEl) {
            t.webviewEl.classList.toggle('is-hidden-tab', t.id !== activeBrowserTabId);
        }
    }
    const urlInp = document.getElementById('rvp-browser-url');
    if (urlInp) urlInp.value = target.url || '';
    renderBrowserTabsBar();
    return target;
}

function closeBrowserTab(tabId) {
    initBrowserTabs();
    const idx = browserTabs.findIndex(t => t.id === tabId);
    if (idx < 0) return false;
    const [removed] = browserTabs.splice(idx, 1);
    if (removed && removed.webviewEl) {
        try { removed.webviewEl.remove(); } catch (_) {}
    }
    if (browserTabs.length === 0) {
        createBrowserTab('https://www.google.com', true);
        return true;
    }
    if (activeBrowserTabId === tabId) {
        const nextTab = browserTabs[Math.max(0, idx - 1)] || browserTabs[0];
        switchBrowserTab(nextTab.id);
    } else {
        renderBrowserTabsBar();
    }
    return true;
}

function getActiveBrowserTab() {
    initBrowserTabs();
    return browserTabs.find(t => t.id === activeBrowserTabId) || browserTabs[0] || null;
}

function getEmbeddedWebview() {
    const active = getActiveBrowserTab();
    return active ? active.webviewEl : document.getElementById('ag-chrome-webview');
}

function navigateEmbeddedBrowser(rawUrl) {
    const url = normalizeBrowserTargetUrl(rawUrl);
    const active = getActiveBrowserTab();
    if (!active || !active.webviewEl) return;
    active.url = url;
    active.title = getShortTabLabel('', url);
    const urlInp = document.getElementById('rvp-browser-url');
    if (urlInp) urlInp.value = url;
    renderBrowserTabsBar();
    if (active.domReady && typeof active.webviewEl.loadURL === 'function') {
        try { active.webviewEl.loadURL(url); } catch (_) { active.webviewEl.src = url; }
    } else {
        active.webviewEl.src = url;
    }
}

function browserNavAction(act) {
    const wv = getEmbeddedWebview();
    if (!wv) return;
    try {
        if (act === 'back' && wv.canGoBack && wv.canGoBack()) wv.goBack();
        else if (act === 'forward' && wv.canGoForward && wv.canGoForward()) wv.goForward();
        else if (act === 'reload' && wv.reload) wv.reload();
    } catch (_) {}
}

function openBrowserExternal() {
    const active = getActiveBrowserTab();
    let url = document.getElementById('rvp-browser-url')?.value || active?.url || 'https://www.google.com';
    try {
        if (active?.domReady && active?.webviewEl?.getURL) url = active.webviewEl.getURL() || url;
    } catch (_) {}
    if (window.shiroDesktop?.openExternal) window.shiroDesktop.openExternal(url);
    else window.open(url, '_blank');
}

function waitForWebviewDomReady(tabObj, timeoutMs = 8000) {
    return new Promise((resolve) => {
        if (!tabObj || !tabObj.webviewEl) return resolve(false);
        if (tabObj.domReady) return resolve(true);
        let done = false;
        const finish = (ok) => {
            if (done) return;
            done = true;
            tabObj.webviewEl.removeEventListener('dom-ready', onReady);
            resolve(ok);
        };
        const onReady = () => {
            tabObj.domReady = true;
            finish(true);
        };
        tabObj.webviewEl.addEventListener('dom-ready', onReady);
        setTimeout(() => finish(Boolean(tabObj.domReady)), timeoutMs);
    });
}

function waitForWebviewLoad(wv, timeoutMs = 14000) {
    return new Promise((resolve) => {
        let done = false;
        let failInfo = null;
        const cleanup = () => {
            wv.removeEventListener('did-finish-load', onLoad);
            wv.removeEventListener('did-stop-loading', onStop);
            wv.removeEventListener('did-fail-load', onFail);
        };
        const finish = () => {
            if (done) return;
            done = true;
            cleanup();
            resolve({ ok: !failInfo, failInfo });
        };
        const onLoad = () => setTimeout(finish, 400);
        const onStop = () => setTimeout(finish, 450);
        const onFail = (e) => {
            if (e && e.isMainFrame !== false && e.errorCode !== -3) {
                failInfo = `${e.errorDescription || 'Load failed'} (${e.errorCode})`;
                finish();
            }
        };
        wv.addEventListener('did-finish-load', onLoad);
        wv.addEventListener('did-stop-loading', onStop);
        wv.addEventListener('did-fail-load', onFail);
        setTimeout(finish, timeoutMs);
    });
}

async function captureWebviewJpegBase64(wv) {
    try {
        if (!wv || typeof wv.capturePage !== 'function') return '';
        const nativeImg = await Promise.race([
            wv.capturePage(),
            new Promise(resolve => setTimeout(() => resolve(null), 5000)),
        ]);
        if (!nativeImg || typeof nativeImg.toDataURL !== 'function') return '';
        const pngDataUrl = nativeImg.toDataURL();
        if (!pngDataUrl || !pngDataUrl.startsWith('data:image/')) return '';
        return await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                try {
                    const maxW = 1024;
                    const scale = img.width > maxW ? (maxW / img.width) : 1;
                    const cw = Math.max(1, Math.round(img.width * scale));
                    const ch = Math.max(1, Math.round(img.height * scale));
                    const canvas = document.createElement('canvas');
                    canvas.width = cw;
                    canvas.height = ch;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, cw, ch);
                    const jpegUrl = canvas.toDataURL('image/jpeg', 0.68);
                    const b64 = jpegUrl.replace(/^data:image\/jpeg;base64,/, '');
                    resolve(b64);
                } catch (_) {
                    resolve('');
                }
            };
            img.onerror = () => resolve('');
            img.src = pngDataUrl;
        });
    } catch (_) {
        return '';
    }
}

function formatBrowserTabsSummary() {
    return browserTabs.map((t, idx) => {
        const mark = t.id === activeBrowserTabId ? '[ACTIVE] ' : '';
        return `Tab ${idx + 1} (${t.id}): ${mark}${getShortTabLabel(t.title, t.url)} -> ${t.url}`;
    }).join('\n');
}

async function inspectWebviewDomAndVision(wv) {
    const domSnap = await wv.executeJavaScript(`(() => {
        const vw = window.innerWidth || document.documentElement.clientWidth || 800;
        const vh = window.innerHeight || document.documentElement.clientHeight || 600;
        document.querySelectorAll('[data-shiro-idx]').forEach(n => n.removeAttribute('data-shiro-idx'));
        const sel = 'a[href],button,input:not([type="hidden"]),textarea,select,[role="button"],[role="link"],[role="tab"],[contenteditable="true"],ytd-video-renderer a#video-title,ytd-rich-item-renderer a#video-title-link';
        const rawNodes = Array.from(document.querySelectorAll(sel));
        const seen = new Set();
        const elements = [];
        for (const el of rawNodes) {
            if (elements.length >= 50) break;
            if (seen.has(el)) continue;
            seen.add(el);
            const r = el.getBoundingClientRect();
            if (r.width < 6 || r.height < 6) continue;
            if (r.bottom < -40 || r.top > vh + 120 || r.right < 0 || r.left > vw) continue;
            const st = window.getComputedStyle(el);
            if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
            const idx = elements.length + 1;
            el.setAttribute('data-shiro-idx', String(idx));
            const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.name || '').replace(/\\s+/g, ' ').trim().slice(0, 90);
            if (!text && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') continue;
            elements.push({
                idx,
                tag: el.tagName.toLowerCase(),
                role: el.getAttribute('role') || el.type || '',
                label: text || (el.placeholder || el.name || el.type || el.tagName.toLowerCase()),
                href: el.tagName === 'A' ? String(el.href || '').slice(0, 140) : '',
                x: Math.round(r.left + r.width / 2),
                y: Math.round(r.top + r.height / 2),
                w: Math.round(r.width),
                h: Math.round(r.height),
            });
        }
        const bodyText = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim();
        const urlNow = location.href || '';
        const titleNow = document.title || '';
        const hasCaptchaFrame = Boolean(document.querySelector('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare"],#captcha-form,.g-recaptcha'));
        const captchaTextRx = new RegExp("unusual traffic from your computer|i'm not a robot|verify you are human|checking if the site connection is secure|please verify you are a human|complete the security check|saya bukan robot", "i");
        const isSorryUrl = new RegExp("google\\\\.[^/]+/sorry", "i").test(urlNow);
        const captchaDetected = isSorryUrl || hasCaptchaFrame || captchaTextRx.test(bodyText.slice(0, 2500));
        const captchaReason = isSorryUrl ? 'Google Sorry Verification' : (hasCaptchaFrame ? 'CAPTCHA Widget' : (captchaDetected ? 'Anti-Bot Challenge Text' : ''));
        return {
            ok: true,
            url: urlNow,
            title: titleNow,
            viewport: { width: vw, height: vh },
            captcha_detected: captchaDetected,
            captcha_reason: captchaReason,
            text: bodyText.slice(0, 4200),
            elements,
        };
    })()`, true);

    const screenshotBase64 = await captureWebviewJpegBase64(wv);
    const elLines = (domSnap.elements || []).map(e => {
        const hrefPart = e.href ? ` -> ${e.href}` : '';
        const rolePart = e.role ? ` type=${e.role}` : '';
        return `[#${e.idx}] <${e.tag}${rolePart}> "${e.label}" (x=${e.x}, y=${e.y})${hrefPart}`;
    });
    const activeTab = getActiveBrowserTab();
    if (activeTab) {
        if (domSnap.url) activeTab.url = domSnap.url;
        if (domSnap.title) activeTab.title = domSnap.title;
        renderBrowserTabsBar();
    }
    return {
        ok: true,
        url: domSnap.url,
        title: domSnap.title,
        viewport: domSnap.viewport,
        captcha_detected: domSnap.captcha_detected,
        captcha_reason: domSnap.captcha_reason,
        elements_count: (domSnap.elements || []).length,
        _elements: domSnap.elements || [],
        screenshot_base64: screenshotBase64,
        screenshot_mime: 'image/jpeg',
        output: `${domSnap.text}\n\nOpen Tabs (${browserTabs.length}):\n${formatBrowserTabsSummary()}\n\nInteractive Elements (DOM Inspect):\n${elLines.join('\n') || '(none detected)'}`,
    };
}

async function executeEmbeddedBrowserCommand(cmdId, action, args = {}) {
    openRightViewTab('browser');
    initBrowserTabs();
    const pill = document.getElementById('rvp-browser-agent-pill');
    const pillTxt = document.getElementById('rvp-browser-agent-status');
    const setStatus = (msg) => {
        if (pill) pill.classList.remove('hidden');
        if (pillTxt) pillTxt.textContent = String(msg || '').slice(0, 90);
    };
    setStatus(`Shiro Browser · ${action} ${args.url || args.target || (args.element_index ? '#' + args.element_index : '')}`);

    let result = { ok: false, output: 'Embedded Chrome webview not available' };

    try {
        if (action === 'list_tabs') {
            const active = getActiveBrowserTab();
            result = {
                ok: true,
                url: active?.url || '',
                title: active?.title || '',
                output: `Open Browser Tabs (${browserTabs.length}):\n${formatBrowserTabsSummary()}`,
            };
        } else if (action === 'close_tab') {
            let targetTab = null;
            if (args.tab_id) targetTab = browserTabs.find(t => t.id === args.tab_id);
            else if (args.tab_index) targetTab = browserTabs[Math.max(0, parseInt(args.tab_index, 10) - 1)];
            else targetTab = getActiveBrowserTab();
            if (!targetTab) {
                result = { ok: false, output: 'Tab not found.' };
            } else {
                closeBrowserTab(targetTab.id);
                const active = getActiveBrowserTab();
                result = {
                    ok: true,
                    url: active?.url || '',
                    title: active?.title || '',
                    output: `Closed tab "${targetTab.title || targetTab.id}".\nRemaining Tabs (${browserTabs.length}):\n${formatBrowserTabsSummary()}`,
                };
            }
        } else if (action === 'switch_tab') {
            let targetTab = null;
            if (args.tab_id) targetTab = browserTabs.find(t => t.id === args.tab_id);
            else if (args.tab_index) targetTab = browserTabs[Math.max(0, parseInt(args.tab_index, 10) - 1)];
            if (!targetTab) {
                result = { ok: false, output: `Tab not found. Open tabs:\n${formatBrowserTabsSummary()}` };
            } else {
                switchBrowserTab(targetTab.id);
                await waitForWebviewDomReady(targetTab, 6000);
                result = await inspectWebviewDomAndVision(targetTab.webviewEl);
            }
        } else {
            if (action === 'new_tab' || (action === 'open' && args.new_tab)) {
                const targetUrl = args.url || 'https://www.google.com';
                setStatus(`Shiro Browser · Tab Baru ${targetUrl}`);
                const createdTab = createBrowserTab(targetUrl, true);
                if (createdTab && createdTab.webviewEl) {
                    const loadPromise = waitForWebviewLoad(createdTab.webviewEl, 14000);
                    await waitForWebviewDomReady(createdTab, 8000);
                    const loadRes = await loadPromise;
                    await new Promise(rp => setTimeout(rp, 400));
                    if (!loadRes.ok) {
                        result = { ok: false, url: createdTab.url, output: `Failed to load ${createdTab.url}: ${loadRes.failInfo}` };
                    } else {
                        result = await inspectWebviewDomAndVision(createdTab.webviewEl);
                    }
                }
            } else {
                const activeTab = getActiveBrowserTab();
                const wv = activeTab ? activeTab.webviewEl : null;
                if (wv) {
                    if (action === 'open' || action === 'search') {
                        const targetUrl = action === 'search'
                            ? `https://www.bing.com/search?q=${encodeURIComponent(args.query || '')}`
                            : (args.url || 'https://www.google.com');
                        setStatus(`Shiro Browser · Membuka ${targetUrl}`);
                        const loadPromise = waitForWebviewLoad(wv, 14000);
                        navigateEmbeddedBrowser(targetUrl);
                        await waitForWebviewDomReady(activeTab, 8000);
                        const loadRes = await loadPromise;
                        await new Promise(rp => setTimeout(rp, 400));
                        if (!loadRes.ok) {
                            result = { ok: false, url: activeTab.url, output: `Failed to load ${activeTab.url}: ${loadRes.failInfo}` };
                        } else {
                            setStatus('Shiro Vision · Membaca tampilan visual & DOM inspect...');
                            result = await inspectWebviewDomAndVision(wv);
                            await performShiroAutonomousScan(result._elements);
                        }
                    } else if (action === 'gemini_web_ask') {
                        setStatus('Gemini MCP: Menghubungkan ke otak Gemini Web...');
                        let gemTab = (typeof browserTabs !== 'undefined' && Array.isArray(browserTabs))
                            ? browserTabs.find(tb => String(tb.url || '').includes('gemini.google.com'))
                            : null;
                        if (!gemTab) {
                            if (typeof createBrowserTab === 'function') {
                                gemTab = createBrowserTab('https://gemini.google.com/app', true);
                            } else {
                                if (wv) wv.loadURL('https://gemini.google.com/app');
                                gemTab = activeTab;
                            }
                        } else if (typeof activateBrowserTab === 'function') {
                            activateBrowserTab(gemTab.id);
                        }
                        const gemWv = (gemTab && (gemTab.webviewEl || gemTab.webview)) || wv;
                        await waitForWebviewDomReady(gemTab || activeTab, 12000);
                        await new Promise(r => setTimeout(r, 1200));

                        const curUrl = (gemWv && typeof gemWv.getURL === 'function') ? String(gemWv.getURL() || '') : '';
                        if (curUrl.includes('accounts.google.com') || curUrl.includes('ServiceLogin')) {
                            if (typeof openRightViewPanel === 'function') openRightViewPanel('browser');
                            result = {
                                ok: false,
                                output: 'Anda belum login ke **Gemini Web** di browser bawaan ShiroHaru. Silakan login sekali di panel **Browser** sebelah kanan (akun Google Anda), lalu kirim ulang pesan Anda.',
                            };
                        } else {
                            const promptJson = JSON.stringify(String(args.prompt || ''));
                            const submitRes = await gemWv.executeJavaScript(`(async () => {
                                const prevNodes = document.querySelectorAll('model-response, .model-response-text, message-content, [data-response-id]');
                                const prevCount = prevNodes.length;
                                const prevLastText = prevCount ? (prevNodes[prevCount - 1].innerText || '').trim() : '';
                                const input = document.querySelector('div.ql-editor[contenteditable="true"], rich-textarea [contenteditable="true"], [role="textbox"][contenteditable="true"], textarea');
                                if (!input) return { ok: false, reason: 'no_input' };
                                input.focus();
                                if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
                                    input.value = ${promptJson};
                                    input.dispatchEvent(new Event('input', { bubbles: true }));
                                } else {
                                    input.innerText = ${promptJson};
                                    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${promptJson} }));
                                }
                                await new Promise(r => setTimeout(r, 350));
                                const sendBtn = document.querySelector('button[aria-label*="Send"], button[aria-label*="Kirim"], button.send-button, [data-test-id="send-button"]');
                                if (sendBtn && !sendBtn.disabled) {
                                    sendBtn.click();
                                } else {
                                    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                                }
                                return { ok: true, prevCount, prevLastText };
                            })()`).catch(e => ({ ok: false, reason: e.message }));

                            if (!submitRes || !submitRes.ok) {
                                if (typeof openRightViewPanel === 'function') openRightViewPanel('browser');
                                result = {
                                    ok: false,
                                    output: 'Kolom chat Gemini Web belum siap (pastikan Anda sudah masuk ke Gemini Web di tab Browser sebelah kanan, lalu coba lagi).',
                                };
                            } else {
                                let lastText = '';
                                let stableTicks = 0;
                                const deadline = Date.now() + 150000;
                                while (Date.now() < deadline) {
                                    await new Promise(r => setTimeout(r, 900));
                                    const poll = await gemWv.executeJavaScript(`(() => {
                                        const stopBtn = document.querySelector('button[aria-label*="Stop"], button[aria-label*="Berhenti"], .stop-icon');
                                        const nodes = Array.from(document.querySelectorAll('model-response, message-content.model-response-text, .response-content'));
                                        const last = nodes.length ? nodes[nodes.length - 1] : null;
                                        const txt = last ? (last.innerText || '').trim() : '';
                                        return { count: nodes.length, txt, streaming: Boolean(stopBtn) };
                                    })()`).catch(() => ({ count: 0, txt: '', streaming: false }));
                                    const isNew = poll.txt && (poll.count > submitRes.prevCount || poll.txt !== submitRes.prevLastText);
                                    if (isNew) {
                                        if (poll.txt === lastText && !poll.streaming) {
                                            stableTicks += 1;
                                            if (stableTicks >= 2) break;
                                        } else {
                                            lastText = poll.txt;
                                            stableTicks = 0;
                                        }
                                    }
                                }
                                result = lastText
                                    ? { ok: true, output: lastText }
                                    : { ok: false, output: 'Timeout menunggu respons dari Gemini Web. Cek tab Browser untuk melihat status Gemini Web.' };
                            }
                        }
                    } else if (action === 'screenshot') {
                        if (typeof openRightViewPanel === 'function') openRightViewPanel('browser');
                        await waitForWebviewDomReady(activeTab, 6000);
                        await new Promise(r => setTimeout(r, 320));
                        setStatus(currentLang === 'id' ? 'Mengambil tangkapan layar Browser bawaan...' : 'Capturing screenshot from built-in Browser...');
                        let b64 = await captureWebviewJpegBase64(wv);
                        let capMime = 'image/jpeg';
                        if (!b64 && wv && typeof wv.capturePage === 'function') {
                            try {
                                const rawImg = await wv.capturePage();
                                if (rawImg && typeof rawImg.toPNG === 'function') {
                                    const pngBuf = rawImg.toPNG();
                                    if (pngBuf && pngBuf.length > 0) {
                                        let bin = '';
                                        for (let i = 0; i < pngBuf.length; i++) bin += String.fromCharCode(pngBuf[i]);
                                        b64 = btoa(bin);
                                        capMime = 'image/png';
                                    }
                                } else if (rawImg && typeof rawImg.toDataURL === 'function') {
                                    const durl = rawImg.toDataURL();
                                    if (durl && durl.startsWith('data:image/png;base64,')) {
                                        b64 = durl.replace(/^data:image\/png;base64,/, '');
                                        capMime = 'image/png';
                                    }
                                }
                            } catch (_) {}
                        }
                        result = b64
                            ? { ok: true, imageData: { mimeType: capMime, data: b64 }, output: 'Captured built-in browser screenshot.' }
                            : { ok: false, output: 'Failed to capture screenshot from built-in browser.' };
                    } else if (action === 'dismiss_overlay') {
                        await waitForWebviewDomReady(activeTab, 4000);
                        const dismissed = await wv.executeJavaScript(`(() => {
                            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                            const btns = Array.from(document.querySelectorAll('button,a,[role="button"]')).filter(el => /^(close|skip|dismiss|no thanks|reject|tutup|lewati|×|x)$/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
                            if (btns[0]) { btns[0].click(); return true; }
                            return false;
                        })()`).catch(() => false);
                        result = { ok: true, output: dismissed ? 'Dismissed overlay/popup element.' : 'Sent Escape key to dismiss overlay.' };
                    } else if (action === 'read' || action === 'snapshot') {
                        await waitForWebviewDomReady(activeTab, 8000);
                        setStatus('Shiro Vision · Membaca tampilan visual & DOM inspect...');
                            result = await inspectWebviewDomAndVision(wv);
                            await performShiroAutonomousScan(result._elements);
                    } else if (action === 'type') {
                        await waitForWebviewDomReady(activeTab, 8000);
                        const tJson = JSON.stringify(String(args.target || ''));
                        const txtJson = JSON.stringify(String(args.text || ''));
                        const elIdx = Number.isInteger(Number(args.element_index)) ? Number(args.element_index) : 0;
                        const pe = Boolean(args.press_enter);
                        const loc = await wv.executeJavaScript(`(() => {
                            const idx = ${elIdx};
                            const sel = ${tJson};
                            const inputs = Array.from(document.querySelectorAll('input:not([type=hidden]),textarea,[contenteditable=true]'));
                            let el = idx > 0 ? document.querySelector('[data-shiro-idx="' + idx + '"]') : null;
                            if (!el && sel) { try { el = document.querySelector(sel); } catch (_) {} }
                            if (!el && sel) {
                                const q = sel.toLowerCase();
                                el = inputs.find(i => (i.placeholder || '').toLowerCase().includes(q) || (i.getAttribute('aria-label') || '').toLowerCase().includes(q) || (i.name || '').toLowerCase().includes(q) || (i.id || '').toLowerCase().includes(q));
                            }
                            if (!el) el = inputs[0] || null;
                            if (!el) return { found: false };
                            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
                            const r = el.getBoundingClientRect();
                            return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
                        })()`, true);

                        if (loc && loc.found) {
                            setStatus(`Shiro Cursor · Mengetik di (${loc.x}, ${loc.y})...`);
                            await glideShiroCursorTo(loc.x, loc.y, {
                                durationMs: 420,
                                click: true,
                                highlightRect: { left: loc.left, top: loc.top, w: loc.w, h: loc.h },
                            });
                            await new Promise(rp => setTimeout(rp, 120));
                        }

                        const r = await wv.executeJavaScript(`(() => {
                            const idx = ${elIdx};
                            const sel = ${tJson};
                            const val = ${txtJson};
                            const inputs = Array.from(document.querySelectorAll('input:not([type=hidden]),textarea,[contenteditable=true]'));
                            let el = idx > 0 ? document.querySelector('[data-shiro-idx="' + idx + '"]') : null;
                            if (!el && sel) { try { el = document.querySelector(sel); } catch (_) {} }
                            if (!el && sel) {
                                const q = sel.toLowerCase();
                                el = inputs.find(i => (i.placeholder || '').toLowerCase().includes(q) || (i.getAttribute('aria-label') || '').toLowerCase().includes(q) || (i.name || '').toLowerCase().includes(q) || (i.id || '').toLowerCase().includes(q));
                            }
                            if (!el) el = inputs[0] || null;
                            if (!el) return { ok: false, url: location.href, title: document.title, output: 'Input field not found: ' + (sel || '#' + idx) };
                            el.focus();
                            if (el.isContentEditable) {
                                el.textContent = val;
                                el.dispatchEvent(new Event('input', { bubbles: true }));
                            } else {
                                const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
                                if (setter) setter.call(el, val);
                                else el.value = val;
                                el.dispatchEvent(new Event('input', { bubbles: true }));
                                el.dispatchEvent(new Event('change', { bubbles: true }));
                            }
                            if (${pe}) {
                                el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                                el.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                                el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                                const form = el.closest('form');
                                if (form) form.requestSubmit ? form.requestSubmit() : form.submit();
                            }
                            return { ok: true, url: location.href, title: document.title, output: 'Typed "' + val.slice(0, 60) + '" into input field.' };
                        })()`, true);

                        if (pe) {
                            await waitForWebviewLoad(wv, 8000);
                            await new Promise(rp => setTimeout(rp, 500));
                        } else {
                            await new Promise(rp => setTimeout(rp, 300));
                        }
                        const afterSnap = await inspectWebviewDomAndVision(wv);
                        result = {
                            ...afterSnap,
                            ok: r.ok,
                            output: `${r.output}\n\n${afterSnap.output}`,
                        };
                    } else if (action === 'click') {
                        await waitForWebviewDomReady(activeTab, 8000);
                        const tJson = JSON.stringify(String(args.target || ''));
                        const elIdx = Number.isInteger(Number(args.element_index)) ? Number(args.element_index) : 0;
                        const hasCoords = Number.isFinite(Number(args.x)) && Number.isFinite(Number(args.y)) && args.x !== undefined && args.y !== undefined;
                        const coordX = hasCoords ? Math.round(Number(args.x)) : -1;
                        const coordY = hasCoords ? Math.round(Number(args.y)) : -1;

                        const loc = await wv.executeJavaScript(`(() => {
                            const idx = ${elIdx};
                            const sel = ${tJson};
                            const hx = ${coordX};
                            const hy = ${coordY};
                            let el = null;
                            if (idx > 0) el = document.querySelector('[data-shiro-idx="' + idx + '"]');
                            if (!el && sel) { try { el = document.querySelector(sel); } catch (_) {} }
                            if (!el && sel) {
                                const q = sel.toLowerCase();
                                const cands = Array.from(document.querySelectorAll('a,button,[role=button],[role=link],[role=tab],input[type=submit],ytd-video-renderer a#video-title'));
                                el = cands.find(x => (x.innerText || x.value || x.getAttribute('aria-label') || x.getAttribute('title') || '').toLowerCase().includes(q));
                            }
                            if (!el && hx >= 0 && hy >= 0) {
                                el = document.elementFromPoint(hx, hy);
                                return { found: true, byCoords: true, x: hx, y: hy, label: el ? (el.innerText || el.getAttribute('aria-label') || el.tagName).slice(0, 60) : ('(' + hx + ',' + hy + ')') };
                            }
                            if (!el) return { found: false };
                            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
                            const r = el.getBoundingClientRect();
                            return {
                                found: true,
                                byCoords: false,
                                x: Math.round(r.left + r.width / 2),
                                y: Math.round(r.top + r.height / 2),
                                left: Math.round(r.left),
                                top: Math.round(r.top),
                                w: Math.round(r.width),
                                h: Math.round(r.height),
                                label: (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || sel || '#' + idx).replace(/\\s+/g, ' ').trim().slice(0, 60),
                            };
                        })()`, true);

                        if (!loc || !loc.found) {
                            const failSnap = await inspectWebviewDomAndVision(wv);
                            result = {
                                ...failSnap,
                                ok: false,
                                output: `Clickable element not found: ${args.target || ('#' + elIdx)}\n\n${failSnap.output}`,
                            };
                        } else {
                            setStatus(`Shiro Cursor · Klik "${loc.label}" (${loc.x}, ${loc.y})`);
                            await glideShiroCursorTo(loc.x, loc.y, {
                                durationMs: 440,
                                click: true,
                                highlightRect: loc.byCoords ? null : { left: loc.left, top: loc.top, w: loc.w, h: loc.h },
                            });
                            await new Promise(rp => setTimeout(rp, 120));

                            let clickMsg = `Clicked "${loc.label}" at (${loc.x}, ${loc.y})`;
                            if (loc.byCoords && typeof wv.sendInputEvent === 'function') {
                                wv.sendInputEvent({ type: 'mouseMove', x: loc.x, y: loc.y });
                                wv.sendInputEvent({ type: 'mouseDown', x: loc.x, y: loc.y, button: 'left', clickCount: 1 });
                                wv.sendInputEvent({ type: 'mouseUp', x: loc.x, y: loc.y, button: 'left', clickCount: 1 });
                            } else {
                                const r = await wv.executeJavaScript(`(() => {
                                    const idx = ${elIdx};
                                    const sel = ${tJson};
                                    const cx = ${loc.x};
                                    const cy = ${loc.y};
                                    let el = null;
                                    if (idx > 0) el = document.querySelector('[data-shiro-idx="' + idx + '"]');
                                    if (!el && sel) { try { el = document.querySelector(sel); } catch (_) {} }
                                    if (!el && sel) {
                                        const q = sel.toLowerCase();
                                        const cands = Array.from(document.querySelectorAll('a,button,[role=button],[role=link],[role=tab],input[type=submit],ytd-video-renderer a#video-title'));
                                        el = cands.find(x => (x.innerText || x.value || x.getAttribute('aria-label') || x.getAttribute('title') || '').toLowerCase().includes(q));
                                    }
                                    if (!el) el = document.elementFromPoint(cx, cy);
                                    if (!el) return { ok: false, output: 'Element vanished before click.' };
                                    const blankAnchor = el.closest ? el.closest('a[target="_blank"]') : null;
                                    if (blankAnchor) blankAnchor.removeAttribute('target');
                                    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: cx, clientY: cy }));
                                    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: cx, clientY: cy }));
                                    el.click();
                                    return { ok: true, output: 'Clicked: ' + (el.innerText || el.getAttribute('aria-label') || sel || '#' + idx).replace(/\\s+/g, ' ').trim().slice(0, 80) };
                                })()`, true);
                                clickMsg = r.output || clickMsg;
                            }
                            await new Promise(rp => setTimeout(rp, 1000));
                            const afterSnap = await inspectWebviewDomAndVision(wv);
                            result = {
                                ...afterSnap,
                                ok: true,
                                output: `${clickMsg}\n\n${afterSnap.output}`,
                            };
                        }
                    } else if (action === 'scroll') {
                        await waitForWebviewDomReady(activeTab, 8000);
                        const d = String(args.direction || 'down').toLowerCase();
                        setStatus(`Shiro Browser · Scroll ${d}`);
                        const stageEl = document.getElementById('rvp-webview-stage');
                        const sw = stageEl ? stageEl.clientWidth : 640;
                        const sh = stageEl ? stageEl.clientHeight : 480;
                        const scrollTargetY = (d === 'up' || d === 'top') ? Math.round(sh * 0.28) : Math.round(sh * 0.68);
                        await glideShiroCursorTo(Math.round(sw * 0.52), scrollTargetY, { durationMs: 320, click: false });
                        await wv.executeJavaScript(`(() => {
                            if ('${d}' === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
                            else if ('${d}' === 'bottom') window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
                            else if ('${d}' === 'up') window.scrollBy({ top: -520, behavior: 'smooth' });
                            else window.scrollBy({ top: 520, behavior: 'smooth' });
                            return true;
                        })()`, true);
                        await new Promise(rp => setTimeout(rp, 400));
                        const afterSnap = await inspectWebviewDomAndVision(wv);
                        result = {
                            ...afterSnap,
                            ok: true,
                            output: `Scrolled ${d}\n\n${afterSnap.output}`,
                        };
                    }
                }
            }
        }
    } catch (err) {
        result = { ok: false, output: `Browser execution error: ${err.message}` };
    } finally {
        if (pill) pill.classList.add('hidden');
        scheduleHideShiroVirtualCursor(4500);
        try {
            await fetch(`/api/browser/result/${encodeURIComponent(cmdId)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...result, _elements: undefined }),
            });
        } catch (_) {}
    }
}

async function runRightPanelCommand() {
    const inp = document.getElementById('rvp-term-cmd');
    const log = document.getElementById('rvp-term-log');
    if (!inp || !log) return;
    const cmd = inp.value.trim();
    if (!cmd) return;
    inp.value = '';
    log.textContent += `\nPS> ${cmd}\n`;
    try {
        const res = await fetch('/api/terminal/run', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ command: cmd })
        });
        const data = await res.json();
        log.textContent += (data.output || '') + '\n';
        log.scrollTop = log.scrollHeight;
        loadBackgroundTasks();
    } catch (e) {
        log.textContent += `Error: ${e.message}\n`;
    }
}

function useStarterPrompt(text) {
    if (!userInput) return;
    userInput.value = text;
    adjustInputHeight();
    userInput.focus();
}

// --- Startup Intro Splash & Google-AI Mouse-Reactive Abstract Wave ---
let waveRafId = null;

function syncChatHeroVisibility(hasMsgs) {
    const hero = document.getElementById('chat-start-hero');
    if (!hero) return;
    const msgCount = chatMessages ? chatMessages.querySelectorAll('.message:not(#typing-indicator)').length : 0;
    const show = hasMsgs === false ? true : (hasMsgs === true ? false : msgCount === 0);
    hero.classList.toggle('hidden', !show);
}

function initStartupAndWaveHero() {
    const splash = document.getElementById('startup-splash');
    if (splash) {
        dismissStartupSplash();
    }

    const canvas = document.getElementById('hero-wave-canvas');
    const hero = document.getElementById('chat-start-hero');
    if (!canvas || !hero) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let targetX = 0.5, targetY = 0.5, curX = 0.5, curY = 0.5, phase = 0;
    let lastW = 0, lastH = 0, lastDpr = 0;

    function resize() {
        const rect = hero.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width || hero.clientWidth || 0));
        const h = Math.max(1, Math.round(rect.height || hero.clientHeight || 0));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (w <= 1 || h <= 1) return { w: lastW || 800, h: lastH || 420 };
        const pixelW = Math.round(w * dpr);
        const pixelH = Math.round(h * dpr);
        if (canvas.width !== pixelW || canvas.height !== pixelH || lastDpr !== dpr) {
            canvas.width = pixelW;
            canvas.height = pixelH;
        }
        lastW = w;
        lastH = h;
        lastDpr = dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return { w, h };
    }
    resize();
    window.addEventListener('resize', resize);
    if (typeof ResizeObserver !== 'undefined') {
        const waveResizeObs = new ResizeObserver(() => {
            resize();
        });
        waveResizeObs.observe(hero);
    }

    hero.addEventListener('mousemove', (ev) => {
        const r = hero.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
            targetX = (ev.clientX - r.left) / r.width;
            targetY = (ev.clientY - r.top) / r.height;
        }
    });

    function drawFrame() {
        if (hero.classList.contains('hidden') || document.hidden) {
            waveRafId = 0;
            return;
        }
        const curClientW = Math.round(hero.clientWidth || 0);
        const curClientH = Math.round(hero.clientHeight || 0);
        if (curClientW > 1 && curClientH > 1 && (curClientW !== lastW || curClientH !== lastH)) {
            resize();
        }
        const w = lastW || curClientW || 800;
        const h = lastH || curClientH || 420;
        curX += (targetX - curX) * 0.06;
        curY += (targetY - curY) * 0.06;
        phase += 0.015;
        ctx.clearRect(0, 0, w, h);

        const isLight = window.ShiroTheme && window.ShiroTheme.isLightActive();
        const ribbons = [
            { color: isLight ? 'rgba(122, 102, 242, 0.16)' : 'rgba(183, 155, 255, 0.18)', amp: 28, freq: 0.0045, speed: 1.0, offset: 0.48 },
            { color: isLight ? 'rgba(69, 180, 255, 0.14)' : 'rgba(95, 196, 255, 0.15)', amp: 22, freq: 0.0058, speed: 1.35, offset: 0.54 },
            { color: isLight ? 'rgba(183, 155, 255, 0.12)' : 'rgba(143, 128, 255, 0.14)', amp: 34, freq: 0.0036, speed: 0.78, offset: 0.60 },
        ];
        const steps = Math.max(24, Math.min(96, Math.round(w / 14)));

        for (const rb of ribbons) {
            ctx.beginPath();
            const baseY = h * rb.offset + (curY - 0.5) * 32;
            ctx.moveTo(0, h);
            for (let i = 0; i <= steps; i++) {
                const x = (i / steps) * w;
                const distMouse = Math.abs(x / w - curX);
                const mouseLift = Math.max(0, 1 - distMouse * 2.2) * (curY - 0.5) * 58;
                const y = baseY + Math.sin(x * rb.freq + phase * rb.speed) * rb.amp + Math.cos(x * 0.0022 - phase) * 14 + mouseLift;
                ctx.lineTo(x, y);
            }
            ctx.lineTo(w, h);
            ctx.closePath();
            ctx.fillStyle = rb.color;
            ctx.fill();
        }
        waveRafId = requestAnimationFrame(drawFrame);
    }

    function startHeroWaveIfVisible() {
        if (!hero.classList.contains('hidden') && !document.hidden) {
            resize();
            if (!waveRafId) waveRafId = requestAnimationFrame(drawFrame);
        } else if (waveRafId) {
            cancelAnimationFrame(waveRafId);
            waveRafId = 0;
        }
    }
    window.startHeroWaveIfVisible = startHeroWaveIfVisible;

    if (typeof MutationObserver !== 'undefined') {
        const heroObs = new MutationObserver(startHeroWaveIfVisible);
        heroObs.observe(hero, { attributes: true, attributeFilter: ['class'] });
    }
    document.addEventListener('visibilitychange', startHeroWaveIfVisible);
    startHeroWaveIfVisible();
}

// Inisialisasi ShiroHaru Desktop Controller v2.0 saat halaman siap
document.addEventListener('DOMContentLoaded', () => {
    window.__shiroInitGuard = true;
    window.__shiroDomReadySafe = true;
    loadFeatureFlags();
    setInterfaceLayout(currentInterfaceLayout);
    setQueuedBehavior(queuedBehavior);
    setSendKeyBehavior(sendKeyBehavior);
    initTitlebarMenus();
    initStartupAndWaveHero();
    if (window.ShiroTheme) {
        const ic = document.getElementById('dt-theme-icon');
        if (ic) ic.className = window.ShiroTheme.isLightActive() ? 'ph ph-sun' : 'ph ph-moon';
    }
    loadAuthSession();
    loadUsageQuota();
    loadProjectsList();
    loadProviderSettings();
    loadAgentSettings();
    loadAgentPrefs();
    refreshChangedFilesBar(activeSessionId);
    refreshBrainState(activeSessionId);
    loadBackgroundTasks();
    initAllPanelResizers();
    initAgModelPickerEvents();
    clampLayoutPanels();
    applyI18nToDOM();
});

const MIN_CHAT_PANE_PX = 380;
const MIN_RIGHT_PANEL_PX = 320;
const MIN_SIDEBAR_PX = 220;
const MAX_SIDEBAR_PX = 360;

function getVisibleSidebarWidth() {
    if (!chatSidebar || window.innerWidth <= 768 || chatSidebar.classList.contains('collapsed')) {
        return 0;
    }
    return Math.max(0, Math.round(chatSidebar.getBoundingClientRect().width || 260));
}

function getMaxRightPanelWidth() {
    return Math.max(MIN_RIGHT_PANEL_PX, window.innerWidth - getVisibleSidebarWidth() - MIN_CHAT_PANE_PX);
}

function getMaxSidebarWidth() {
    const panel = document.getElementById('right-view-panel');
    if (panel && !panel.classList.contains('hidden')) {
        const panelW = Math.round(panel.getBoundingClientRect().width || MIN_RIGHT_PANEL_PX);
        return Math.min(MAX_SIDEBAR_PX, Math.max(MIN_SIDEBAR_PX, window.innerWidth - panelW - MIN_CHAT_PANE_PX));
    }
    return MAX_SIDEBAR_PX;
}

function clampLayoutPanels() {
    const panel = document.getElementById('right-view-panel');
    if (chatSidebar && window.innerWidth > 768 && !chatSidebar.classList.contains('collapsed')) {
        const curSide = Math.round(chatSidebar.getBoundingClientRect().width || 260);
        const clampedSide = Math.min(MAX_SIDEBAR_PX, Math.max(MIN_SIDEBAR_PX, curSide));
        if (Math.abs(curSide - clampedSide) > 1) {
            document.documentElement.style.setProperty('--sidebar-width', `${clampedSide}px`);
            chatSidebar.style.width = `${clampedSide}px`;
        }
    }
    if (panel && !panel.classList.contains('hidden')) {
        const curRight = Math.round(panel.getBoundingClientRect().width || 500);
        const maxRight = getMaxRightPanelWidth();
        const clampedRight = Math.min(maxRight, Math.max(MIN_RIGHT_PANEL_PX, curRight));
        if (Math.abs(curRight - clampedRight) > 1) {
            panel.style.width = `${clampedRight}px`;
        }
    }
}

// --- Drag Resizers for Side Inspector, Settings Sidebar, and Review Split ---
function bindColumnResizer({ resizerId, targetSelector, direction = 'left', minPx = 220, maxRatio = 0.85, getMaxPx = null, storageKey, defaultPx }) {
    const resizer = document.getElementById(resizerId);
    if (!resizer || resizer.dataset.bound === '1') return;
    resizer.dataset.bound = '1';

    const getTarget = () => document.querySelector(targetSelector);
    const computeMaxPx = () => (typeof getMaxPx === 'function' ? Math.max(minPx, getMaxPx()) : Math.max(minPx + 80, Math.floor(window.innerWidth * maxRatio)));
    if (storageKey) {
        try {
            const saved = parseInt(localStorage.getItem(storageKey) || '', 10);
            const t = getTarget();
            const maxInit = computeMaxPx();
            if (t && !Number.isNaN(saved) && saved >= minPx) {
                t.style.width = `${Math.min(maxInit, saved)}px`;
            }
        } catch (_) {}
    }

    resizer.addEventListener('dblclick', () => {
        const t = getTarget();
        if (!t) return;
        t.classList.remove('is-expanded');
        const resetW = Math.min(computeMaxPx(), Math.max(minPx, defaultPx));
        t.style.width = `${resetW}px`;
        if (storageKey) try { localStorage.setItem(storageKey, String(resetW)); } catch (_) {}
    });

    resizer.addEventListener('pointerdown', (e) => {
        const t = getTarget();
        if (!t) return;
        e.preventDefault();
        t.classList.remove('is-expanded');
        const expandIcon = document.getElementById('rvp-expand-icon');
        if (resizerId === 'right-panel-resizer' && expandIcon) expandIcon.className = 'ph ph-arrows-out-simple';
        resizer.classList.add('is-dragging');
        resizer.classList.remove('at-limit');
        document.body.classList.add('is-resizing-panel');
        const startX = e.clientX;
        const startW = t.getBoundingClientRect().width;
        const maxPx = computeMaxPx();

        const onMove = (ev) => {
            const delta = direction === 'right' ? (startX - ev.clientX) : (ev.clientX - startX);
            const rawW = Math.round(startW + delta);
            const nextW = Math.min(maxPx, Math.max(minPx, rawW));
            resizer.classList.toggle('at-limit', rawW <= minPx || rawW >= maxPx);
            t.style.width = `${nextW}px`;
        };
        const onUp = () => {
            resizer.classList.remove('is-dragging', 'at-limit');
            document.body.classList.remove('is-resizing-panel');
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            const finalW = Math.round(t.getBoundingClientRect().width);
            if (storageKey) try { localStorage.setItem(storageKey, String(finalW)); } catch (_) {}
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    });
}

function initAllPanelResizers() {
    bindColumnResizer({
        resizerId: 'right-panel-resizer',
        targetSelector: '#right-view-panel',
        direction: 'right',
        minPx: MIN_RIGHT_PANEL_PX,
        getMaxPx: getMaxRightPanelWidth,
        storageKey: 'shiro_right_panel_width',
        defaultPx: 500,
    });
    bindColumnResizer({
        resizerId: 'settings-nav-resizer',
        targetSelector: '.ag-settings-sidebar',
        direction: 'left',
        minPx: 180,
        maxRatio: 0.45,
        storageKey: 'shiro_settings_nav_width',
        defaultPx: 235,
    });
    window.addEventListener('resize', () => {
        clampLayoutPanels();
        if (typeof closeAgModelMenu === 'function') closeAgModelMenu();
    });

    const revResizer = document.getElementById('review-split-resizer');
    const revFiles = document.getElementById('rvp-review-files');
    if (revResizer && revFiles && revResizer.dataset.bound !== '1') {
        revResizer.dataset.bound = '1';
        revResizer.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            revResizer.classList.add('is-dragging');
            document.body.classList.add('is-resizing-panel');
            const startY = e.clientY;
            const startH = revFiles.getBoundingClientRect().height;
            const onMove = (ev) => {
                const nextH = Math.min(440, Math.max(85, Math.round(startH + (ev.clientY - startY))));
                revFiles.style.maxHeight = 'none';
                revFiles.style.height = `${nextH}px`;
            };
            const onUp = () => {
                revResizer.classList.remove('is-dragging');
                document.body.classList.remove('is-resizing-panel');
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
        });
    }
}

// --- /brain Hub Artifacts & Custom System Diagnostics UI ---
function applyCheckpointBannerState() {
    // Checkpoint recovery runs silently on the backend without interrupting UI banners.
}

async function refreshBrainState(sessionId) {
    const sid = sessionId || activeSessionId;
    if (!sid) return;
    try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/brain`);
        if (!res.ok) return;
        const data = await res.json();
        const listEl = document.getElementById('rvp-brain-artifacts-list');
        const cntEl = document.getElementById('rvp-brain-count');
        const arts = Array.isArray(data.artifacts) ? data.artifacts : [];
        if (cntEl) cntEl.textContent = String(arts.length);
        if (listEl) {
            listEl.innerHTML = arts.length
                ? arts.map(a => `<button type="button" class="rvp-hub-item" onclick="openFileInInspector('${escapeHtml(a.path.replace(/\\/g, '\\\\'))}')"><i class="ph ph-file-text"></i><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(a.name)}</span></button>`).join('')
                : '<div class="ag-row-desc" style="padding:4px 6px;">No /brain artifacts in this session yet.</div>';
        }
    } catch (_) {}
}

async function openSystemDiagnosticsModal() {
    const modal = document.getElementById('system-diagnostics-modal');
    const grid = document.getElementById('sys-diag-grid');
    if (!modal || !grid) return;
    modal.classList.remove('hidden');
    modal.style.removeProperty('pointer-events');
    grid.innerHTML = '<div class="ag-row-desc">Collecting runtime diagnostics...</div>';
    try {
        const [ipcDiag, srvRes] = await Promise.all([
            window.shiroDesktop?.getDiagnostics ? window.shiroDesktop.getDiagnostics() : Promise.resolve({}),
            fetch('/api/diagnostics').then(r => r.ok ? r.json() : {}).catch(() => ({})),
        ]);
        const rows = [
            ['Application', `ShiroHaru Desktop v${ipcDiag.version || '1.7.5'}`],
            ['Platform', ipcDiag.platform || 'win32 (x64)'],
            ['Runtime Engine', `Core ${ipcDiag.electronVersion || '-'} / Node ${ipcDiag.nodeVersion || '-'}`],
            ['Active Workspace', srvRes.active_workspace || ipcDiag.activeWorkspace || '-'],
            ['OS Privilege', (srvRes.os_admin ?? ipcDiag.isAdmin) ? 'Administrator (Elevated)' : 'Standard User'],
            ['Memory RSS', `${srvRes.memory_mb ?? ipcDiag.memoryMB ?? '-'} MB`],
            ['Uptime', `${srvRes.uptime_sec ?? ipcDiag.uptimeSec ?? 0}s`],
            ['Active Runs / BG Tasks', `${srvRes.active_runs ?? 0} running / ${srvRes.background_tasks ?? 0} tracked`],
        ];
        grid.innerHTML = rows.map(([k, v]) => `
            <div class="sys-diag-row">
                <span class="sys-diag-key">${escapeHtml(k)}</span>
                <span class="sys-diag-val">${escapeHtml(String(v))}</span>
            </div>
        `).join('');
    } catch (e) {
        grid.innerHTML = `<div class="ag-row-desc">Failed to read diagnostics: ${escapeHtml(e.message)}</div>`;
    }
}

function closeSystemDiagnosticsModal() {
    document.getElementById('system-diagnostics-modal')?.classList.add('hidden');
}

// --- Zero-Error Google Account Picker (Local Chrome/Edge Profiles & OAuth v2) ---
function openGoogleAccountPickerModal(profiles = []) {
    const modal = document.getElementById('google-account-picker-modal');
    const list = document.getElementById('gap-profiles-list');
    if (!modal || !list) return;
    list.innerHTML = profiles.map((p, idx) => {
        const initCh = escapeHtml((p.name || p.email || 'G')[0].toUpperCase());
        const avSrc = p.avatar_url || p.picture || '';
        const av = avSrc
            ? `<img src="${escapeHtml(avSrc)}" alt="" referrerpolicy="no-referrer" style="width:100%;height:100%;object-fit:cover;border-radius:50%;" onerror="this.parentElement.textContent='${initCh}'">`
            : initCh;
        return `
            <button type="button" class="gap-profile-card" data-gap-idx="${idx}">
                <div class="account-avatar-badge lg">${av}</div>
                <div style="min-width:0;flex:1;">
                    <div style="font-size:13px;font-weight:600;">${escapeHtml(p.name)}</div>
                    <div style="font-size:11.5px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;">${escapeHtml(p.email)} · ${escapeHtml(p.browser)}</div>
                </div>
                <i class="ph ph-caret-right" style="color:var(--text-muted);"></i>
            </button>
        `;
    }).join('');
    list.querySelectorAll('.gap-profile-card').forEach(btn => {
        btn.addEventListener('click', () => {
            const prof = profiles[parseInt(btn.getAttribute('data-gap-idx'), 10)];
            if (prof) signInWithChromeProfile(prof);
        });
    });
    modal.classList.remove('hidden');
}

function closeGoogleAccountPickerModal() {
    document.getElementById('google-account-picker-modal')?.classList.add('hidden');
}

async function signInWithChromeProfile(profile) {
    closeGoogleAccountPickerModal();
    try {
        const res = await fetch('/api/auth/chrome-profile-signin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(profile)
        });
        const data = await res.json();
        if (res.ok && data.success) {
            loadAuthSession();
            loadUsageQuota();
            loadProjectsList();
            loadSessions();
            const em = data.account?.email || profile.email;
            if (em && em !== lastAuthEmailToast) {
                lastAuthEmailToast = em;
                showToast(`Signed in: ${em}`);
            }
        } else {
            showToast(data.error || 'Failed to sign in with Google profile.');
        }
    } catch (e) {
        showToast('Error: ' + e.message);
    }
}




async function exportActiveSession() {
    try {
        const sid = typeof activeSessionId === 'string' && activeSessionId ? activeSessionId : '';
        let messages = [];
        let title = 'ShiroHaru Conversation';
        if (sid) {
            const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}`);
            if (res.ok) {
                const data = await res.json();
                if (data.session && data.session.title) title = data.session.title;
                if (Array.isArray(data.messages)) messages = data.messages;
            }
        }
        if (!messages.length) {
            const domMsgs = document.querySelectorAll('#chat-messages .message:not(#typing-indicator)');
            domMsgs.forEach((el) => {
                const role = el.classList.contains('user') ? 'user' : 'assistant';
                const bubble = el.querySelector('.message-content');
                const txt = bubble ? (bubble.getAttribute('data-original-text') || bubble.innerText || '') : (el.innerText || '');
                if (txt.trim()) messages.push({ role, content: txt.trim() });
            });
        }
        if (!messages.length) {
            showToast(currentLang === 'id' ? 'Belum ada percakapan untuk diekspor.' : 'No conversation messages to export.');
            return;
        }
        const mdLines = [`# ${title}`, '', `_Exported: ${new Date().toISOString()}_`, ''];
        for (const m of messages) {
            const heading = m.role === 'user' ? '## User' : '## ShiroHaru';
            mdLines.push(heading, '', String(m.content || '').trim(), '');
        }
        const blob = new Blob([mdLines.join('\n')], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'shiroharu-chat';
        const a = document.createElement('a');
        a.href = url;
        a.download = `${safeName}.md`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        showToast(currentLang === 'id' ? `Percakapan diekspor (${safeName}.md).` : `Conversation exported (${safeName}.md).`);
    } catch (err) {
        showToast('Export failed: ' + err.message);
    }
}


// =========================================================================
// PHASES 4-9 UI CONTROLLERS (Gemini Bridge, Universal Attachments, Storage, Multi-Browser)
// =========================================================================

function getAttachmentMediaUrl(att) {
    if (!att || !att.id) return '';
    return `/api/attachments/${encodeURIComponent(att.id)}`;
}

function formatBytesHuman(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1073741824) return (b / 1048576).toFixed(2) + ' MB';
    return (b / 1073741824).toFixed(2) + ' GB';
}

function openShiroLightbox(src, caption = '') {
    const modal = document.getElementById('shiro-lightbox-modal');
    const img = document.getElementById('shiro-lightbox-img');
    const cap = document.getElementById('shiro-lightbox-caption');
    if (img) img.src = src;
    if (cap) cap.textContent = caption || '';
    if (modal) modal.classList.remove('hidden');
}

function closeShiroLightbox() {
    const modal = document.getElementById('shiro-lightbox-modal');
    if (modal) modal.classList.add('hidden');
}

async function downloadAttachmentLocal(attId, filename = 'download', fallbackPath = '') {
    try {
        const res = await fetch(`/api/attachments/${encodeURIComponent(attId)}?download=1`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename || 'file';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            try { URL.revokeObjectURL(url); } catch (_) {}
            try { a.remove(); } catch (_) {}
        }, 1200);
        if (typeof showToast === 'function') showToast(`Mengunduh ${filename}...`);
        return;
    } catch (_) {
        if (window.shiroDesktop && typeof window.shiroDesktop.saveFileAs === 'function') {
            const res = await window.shiroDesktop.saveFileAs({ attachment_id: attId, path: fallbackPath });
            if (res?.ok) showToast('Saved to ' + res.path);
            else if (!res?.cancelled) showToast(res?.error || 'Gagal mengunduh file.');
        } else {
            showToast('Gagal mengunduh file ke lokal.');
        }
    }
}

async function saveAttachmentAs(attId, fallbackPath = '') {
    if (window.shiroDesktop && typeof window.shiroDesktop.saveFileAs === 'function') {
        const res = await window.shiroDesktop.saveFileAs({ attachment_id: attId, path: fallbackPath });
        if (res?.ok) showToast('Saved to ' + res.path);
        else if (!res?.cancelled) showToast(res?.error || 'Could not save file');
    } else {
        await downloadAttachmentLocal(attId, 'attachment', fallbackPath);
    }
}

async function copyAttachmentImage(attId) {
    if (window.shiroDesktop && typeof window.shiroDesktop.copyImageToClipboard === 'function') {
        const res = await window.shiroDesktop.copyImageToClipboard({ attachment_id: attId });
        showToast(res?.ok ? 'Image copied to clipboard' : (res?.error || 'Failed to copy image'));
    } else {
        showToast('Clipboard image copy requires ShiroHaru Desktop.');
    }
}

async function openAttachmentFolder(filePath) {
    if (!filePath) return;
    if (window.shiroDesktop && typeof window.shiroDesktop.openPath === 'function') {
        await window.shiroDesktop.openPath(filePath);
    }
}

async function toggleKeepAttachment(attId, btnEl) {
    try {
        const res = await fetch(`/api/storage/keep/${encodeURIComponent(attId)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: 'Pinned from chat' })
        });
        const data = await res.json();
        if (res.ok && data.success) {
            if (btnEl) {
                btnEl.classList.add('is-pinned');
                btnEl.innerHTML = '<i class="ph-fill ph-push-pin"></i> Kept';
            }
            showToast('Attachment pinned (will not be auto-cleaned)');
        }
    } catch (_) {}
}

function renderAgentAttachmentsHTML(attachments) {
    if (!Array.isArray(attachments) || attachments.length === 0) return '';
    const cards = attachments.map((att) => {
        if (!att) return '';
        const url = getAttachmentMediaUrl(att);
        const dlUrl = `/api/attachments/${encodeURIComponent(att.id)}?download=1`;
        const sizeStr = formatBytesHuman(att.size || 0);
        const isPurged = Boolean(att.purged);
        const isPinned = Boolean(att.pinned || att.retention === 'pinned');
        const folderPath = att.source_path || att.store_path || '';

        let bodyHtml = '';
        if (isPurged) {
            bodyHtml = `
                ${att.thumbnail_data_url ? `<img class="shiro-att-img-thumb" style="opacity:0.55;max-height:140px;" src="${escapeHtml(att.thumbnail_data_url)}" alt="${escapeHtml(att.name)}">` : ''}
                <div class="shiro-att-purged-note"><i class="ph ph-trash"></i> File removed to save space</div>
            `;
        } else if (att.kind === 'image' && att.safe_inline !== false) {
            bodyHtml = `
                <img class="shiro-att-img-thumb" src="${escapeHtml(url)}" alt="${escapeHtml(att.name)}"
                     onclick="openShiroLightbox('${escapeHtml(url)}', '${escapeHtml(att.caption || att.name)}')"
                     onerror="if('${escapeHtml(att.thumbnail_data_url || '')}'){this.src='${escapeHtml(att.thumbnail_data_url || '')}';this.style.opacity='0.6';}">
            `;
        } else if (att.kind === 'audio' && !att.over_limit) {
            const titleLine = att.metadata?.title ? `${att.metadata.title}${att.metadata.artist ? ' — ' + att.metadata.artist : ''}` : att.name;
            bodyHtml = `
                <div class="shiro-att-name">${escapeHtml(titleLine)}</div>
                <audio class="shiro-att-audio" controls preload="metadata" src="${escapeHtml(url)}"></audio>
            `;
        } else if (att.kind === 'video' && !att.over_limit) {
            bodyHtml = `<video class="shiro-att-video" controls preload="metadata" src="${escapeHtml(url)}"></video>`;
        }

        const iconMap = { image: 'ph-image', audio: 'ph-music-notes', video: 'ph-film-strip', document: 'ph-file-pdf', archive: 'ph-file-zip', executable: 'ph-warning', text: 'ph-file-text' };
        const iconCls = iconMap[att.kind] || 'ph-file';
        const warningBanner = att.warning
            ? '<div class="shiro-att-purged-note"><i class="ph ph-warning-circle"></i> Executable/script file — download-only, never auto-opened.</div>'
            : '';

        const actionsHtml = isPurged ? '' : `
            <div class="shiro-att-actions">
                <button type="button" class="shiro-att-btn" onclick="downloadAttachmentLocal('${escapeHtml(att.id)}', '${escapeHtml(att.name)}', '${escapeHtml(folderPath)}')"><i class="ph ph-download-simple"></i> ${currentLang === 'id' ? 'Unduh' : 'Download'}</button>
                <button type="button" class="shiro-att-btn" onclick="saveAttachmentAs('${escapeHtml(att.id)}', '${escapeHtml(folderPath)}')"><i class="ph ph-floppy-disk"></i> ${currentLang === 'id' ? 'Simpan' : 'Save As'}</button>
                ${att.kind === 'image' ? `<button type="button" class="shiro-att-btn" onclick="copyAttachmentImage('${escapeHtml(att.id)}')"><i class="ph ph-copy"></i> ${currentLang === 'id' ? 'Salin Gambar' : 'Copy Image'}</button>` : ''}
                ${folderPath ? `<button type="button" class="shiro-att-btn" onclick="openAttachmentFolder('${escapeHtml(folderPath)}')"><i class="ph ph-folder-open"></i> ${currentLang === 'id' ? 'Buka Folder' : 'Open Folder'}</button>` : ''}
                ${!att.reference ? `<button type="button" class="shiro-att-btn ${isPinned ? 'is-pinned' : ''}" onclick="toggleKeepAttachment('${escapeHtml(att.id)}', this)"><i class="ph ph-push-pin"></i> ${isPinned ? (currentLang === 'id' ? 'Disimpan' : 'Kept') : (currentLang === 'id' ? 'Sematkan' : 'Keep')}</button>` : `<span class="shiro-att-sub">${currentLang === 'id' ? 'Tersimpan langsung di folder proyek/pengguna' : 'Saved directly in project/user dir'}</span>`}
            </div>
        `;

        return `
            <div class="shiro-att-card ${att.warning ? 'is-warning' : ''}" data-att-id="${escapeHtml(att.id)}">
                ${bodyHtml}
                ${warningBanner}
                <div class="shiro-att-meta-row">
                    <div class="shiro-att-icon"><i class="ph ${iconCls}"></i></div>
                    <div class="shiro-att-info">
                        <div class="shiro-att-name">${escapeHtml(att.name)}</div>
                        <div class="shiro-att-sub">${escapeHtml(att.mime || att.kind)} · ${sizeStr}${att.width ? ` · ${att.width}x${att.height}` : ''}</div>
                    </div>
                </div>
                ${actionsHtml}
            </div>
        `;
    }).join('');
    return `<div class="shiro-att-grid">${cards}</div>`;
}

function appendAttachmentsToMessageEl(msgEl, attachments) {
    if (!msgEl || !Array.isArray(attachments) || attachments.length === 0) return;
    const container = msgEl.querySelector('.bubble-container');
    if (!container) return;
    const missing = attachments.filter(att => att && att.id && !container.querySelector(`.shiro-att-card[data-att-id="${CSS.escape(String(att.id))}"]`));
    if (missing.length === 0) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = renderAgentAttachmentsHTML(missing);
    const bar = container.querySelector('.msg-actions-bar');
    if (bar) container.insertBefore(wrap, bar);
    else container.appendChild(wrap);
}

function renderAskUserPromptCard(question, options = []) {
    if (!chatMessages) return;
    const div = document.createElement('div');
    div.className = 'shiro-ask-user-bar';
    const optsHtml = (options || []).map(opt =>
        `<button type="button" class="btn-secondary btn-xs" onclick="submitAskUserOption('${escapeHtml(opt)}', this)">${escapeHtml(opt)}</button>`
    ).join('');
    div.innerHTML = `
        <div style="font-size:13px;font-weight:600;"><i class="ph ph-question"></i> ${escapeHtml(question)}</div>
        ${optsHtml ? `<div class="shiro-ask-user-opts">${optsHtml}</div>` : ''}
    `;
    chatMessages.appendChild(div);
    scrollToBottom(false);
}

function submitAskUserOption(optText, btnEl) {
    if (btnEl) btnEl.closest('.shiro-ask-user-bar')?.remove();
    if (userInput) {
        userInput.value = optText;
        if (typeof sendMessage === 'function') sendMessage();
    }
}

// --- Phase 4 & 5: Gemini MCP (Web Brain + Local Random-Port Bridge + Bundled Cloudflare Tunnel) UI ---
let _lastGeminiBridgeState = null;
let _geminiMcpPollTimer = null;

function applyGeminiMcpVisibility(enabled) {
    const isOn = Boolean(enabled);
    const accCard = document.getElementById('gemini-bridge-status-card');
    if (accCard) accCard.classList.toggle('hidden', !isOn);
    const modelBtn = document.getElementById('ag-mm-gemini-mcp');
    if (modelBtn) modelBtn.classList.toggle('hidden', !isOn);
    const chk = document.getElementById('pref-gemini-mcp-enabled');
    if (chk) chk.checked = isOn;
    const panel = document.getElementById('app-mcp-panel');
    if (panel) panel.classList.toggle('hidden', !isOn);
    const badge = document.getElementById('app-mcp-status-badge');
    if (badge) {
        badge.textContent = isOn ? (currentLang === 'id' ? 'Aktif' : 'Active') : (currentLang === 'id' ? 'Nonaktif' : 'Off');
        badge.style.opacity = isOn ? '1' : '0.65';
    }
}

async function loadGeminiBridgeStatus(refreshIp = false) {
    try {
        const res = await fetch('/api/gemini-bridge/status' + (refreshIp ? '?refresh=1' : ''));
        if (!res.ok) return;
        const d = await res.json();
        _lastGeminiBridgeState = d;
        const isOn = Boolean(d.enabled);
        applyGeminiMcpVisibility(isOn);

        if (!isOn) {
            if (_geminiMcpPollTimer) { clearInterval(_geminiMcpPollTimer); _geminiMcpPollTimer = null; }
            return;
        }

        const webEl = document.getElementById('gb-web-state');
        const ipEl = document.getElementById('gb-public-ip');
        const brEl = document.getElementById('gb-bridge-state');
        const webChip = document.getElementById('gb-web-chip');
        const brChip = document.getElementById('gb-bridge-chip');
        const accUrl = document.getElementById('gb-acc-mcp-url');
        if (webEl) webEl.textContent = d.gemini_web_active ? (currentLang === 'id' ? 'Aktif' : 'Active') : (currentLang === 'id' ? 'Siap' : 'Ready');
        if (webChip) webChip.classList.toggle('is-online', Boolean(d.gemini_web_active || d.public_mcp_url));
        if (ipEl) ipEl.textContent = d.public_ip || 'Detecting...';
        if (brEl) brEl.textContent = d.bridge_active ? `${currentLang === 'id' ? 'Aktif' : 'Active'} (:${d.bridge_port})` : (currentLang === 'id' ? 'Menyiapkan...' : 'Starting...');
        if (brChip) brChip.classList.toggle('is-online', Boolean(d.bridge_active));
        if (accUrl) accUrl.value = d.public_mcp_url || (d.tunnel_status === 'error' ? `Tunnel error: ${d.tunnel_error}` : 'Menghasilkan link tunnel MCP publik...');

        const portVal = document.getElementById('app-mcp-port-val');
        const portChip = document.getElementById('app-mcp-port-chip');
        const tunVal = document.getElementById('app-mcp-tunnel-val');
        const tunChip = document.getElementById('app-mcp-tunnel-chip');
        const pinVal = document.getElementById('app-mcp-pin-val');
        const urlIn = document.getElementById('app-mcp-url-input');
        if (portVal) portVal.textContent = d.bridge_port ? `:${d.bridge_port}` : '-';
        if (portChip) portChip.classList.toggle('is-online', Boolean(d.bridge_active));
        if (tunVal) tunVal.textContent = d.tunnel_status === 'running' ? (currentLang === 'id' ? 'Terhubung (Cloudflare)' : 'Connected (Cloudflare)') : (d.tunnel_status === 'error' ? `Error: ${d.tunnel_error || 'gagal'}` : (currentLang === 'id' ? 'Menyiapkan...' : 'Starting...'));
        if (tunChip) tunChip.classList.toggle('is-online', d.tunnel_status === 'running');
        if (pinVal) pinVal.textContent = d.oauth_pin || '-';
        if (urlIn) urlIn.value = d.public_mcp_url || (d.tunnel_status === 'error' ? `Error: ${d.tunnel_error}` : 'Menghasilkan link tunnel MCP publik...');

        if (d.tunnel_status === 'starting' && !d.public_mcp_url && !_geminiMcpPollTimer) {
            let tries = 0;
            _geminiMcpPollTimer = setInterval(async () => {
                tries += 1;
                if (tries > 20) { clearInterval(_geminiMcpPollTimer); _geminiMcpPollTimer = null; return; }
                await loadGeminiBridgeStatus(false);
                if (_lastGeminiBridgeState?.public_mcp_url || _lastGeminiBridgeState?.tunnel_status !== 'starting') {
                    clearInterval(_geminiMcpPollTimer);
                    _geminiMcpPollTimer = null;
                }
            }, 1200);
        }
    } catch (_) {}
}

async function toggleGeminiMcpFeature(enabled) {
    const isOn = Boolean(enabled);
    applyGeminiMcpVisibility(isOn);
    showToast(isOn ? 'Mengaktifkan Gemini MCP (port acak & tunnel Cloudflare)...' : 'Menonaktifkan Gemini MCP...');
    try {
        const res = await fetch('/api/gemini-bridge/toggle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: isOn })
        });
        const d = await res.json();
        if (res.ok && d.success) {
            await loadGeminiBridgeStatus(isOn);
            if (typeof loadProviderSettings === 'function') await loadProviderSettings();
            if (isOn) {
                showToast(d.public_mcp_url
                    ? `Gemini MCP aktif! Link siap di-copy (port :${d.bridge_port})`
                    : `Gemini MCP aktif di port :${d.bridge_port}, menyiapkan tunnel...`);
            } else {
                showToast('Gemini MCP dinonaktifkan.');
            }
        } else {
            showToast(d.error || 'Gagal mengubah status Gemini MCP.');
            await loadGeminiBridgeStatus(false);
        }
    } catch (e) {
        showToast('Error Gemini MCP: ' + e.message);
    }
}

async function restartGeminiMcpTunnel() {
    showToast('Membuat ulang link tunnel MCP...');
    try {
        const res = await fetch('/api/gemini-bridge/restart-tunnel', { method: 'POST' });
        if (res.ok) await loadGeminiBridgeStatus(false);
    } catch (_) {}
}

async function copyGeminiMcpUrl() {
    const url = _lastGeminiBridgeState?.public_mcp_url || document.getElementById('app-mcp-url-input')?.value || '';
    if (!url || !url.startsWith('https://')) {
        showToast('Link MCP masih disiapkan, tunggu beberapa detik...');
        return;
    }
    try {
        await navigator.clipboard.writeText(url);
        showToast('Link MCP disalin! Paste ke Connectors / MCP di Gemini Web.');
    } catch (_) {
        showToast('Link MCP: ' + url);
    }
}

async function copyGeminiMcpPin() {
    const pin = _lastGeminiBridgeState?.oauth_pin || document.getElementById('app-mcp-pin-val')?.textContent || '';
    if (!pin || pin === '-') return;
    try {
        await navigator.clipboard.writeText(pin);
        showToast('PIN OAuth disalin: ' + pin);
    } catch (_) {}
}

async function openGeminiWebSession() {
    if (typeof openRightViewPanel === 'function' && typeof createBrowserTab === 'function') {
        openRightViewPanel('browser');
        const existing = (typeof browserTabs !== 'undefined' && Array.isArray(browserTabs))
            ? browserTabs.find(tb => String(tb.url || '').includes('gemini.google.com'))
            : null;
        if (existing && typeof activateBrowserTab === 'function') activateBrowserTab(existing.id);
        else createBrowserTab('https://gemini.google.com/app', true);
    } else if (window.shiroDesktop && typeof window.shiroDesktop.openGeminiWebLogin === 'function') {
        await window.shiroDesktop.openGeminiWebLogin();
    } else {
        window.open('https://gemini.google.com/app', '_blank');
    }
    await fetch('/api/gemini-bridge/web-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: true, url: 'https://gemini.google.com/app' })
    }).catch(() => {});
    loadGeminiBridgeStatus(false);
}

// --- Phase 7.8: Settings -> Storage UI ---
async function loadStorageSettingsUI() {
    try {
        const res = await fetch('/api/storage/status');
        if (!res.ok) return;
        const st = await res.json();
        const badge = document.getElementById('stg-free-disk-badge');
        if (badge) badge.textContent = `Free: ${st.free_disk_gb} GB${st.low_disk ? ' (Low Disk!)' : ''}`;
        const cats = st.categories || {};
        const setBar = (valId, fillId, cat) => {
            const vEl = document.getElementById(valId);
            const fEl = document.getElementById(fillId);
            if (vEl) vEl.textContent = `${formatBytesHuman(cat?.bytes || 0)} (${cat?.count || 0} files)`;
            if (fEl) {
                const pct = cat?.quota_bytes > 0 ? Math.min(100, Math.round(((cat?.bytes || 0) / cat.quota_bytes) * 100)) : 0;
                fEl.style.width = pct + '%';
            }
        };
        setBar('stg-temp-val', 'stg-temp-fill', cats.temp);
        setBar('stg-brain-val', 'stg-brain-fill', cats.brain);
        setBar('stg-att-val', 'stg-att-fill', cats.attachments);
        setBar('stg-trash-val', 'stg-trash-fill', cats.trash);
        const cfg = st.settings || {};
        const setV = (id, val, isChk = false) => {
            const el = document.getElementById(id);
            if (!el) return;
            if (isChk) el.checked = Boolean(val);
            else el.value = val;
        };
        setV('stg-autoclean-chk', cfg.auto_clean, true);
        setV('stg-grace-hours', cfg.grace_period_hours ?? 24);
        setV('stg-idle-min', cfg.idle_timeout_min ?? 30);
        setV('stg-temp-quota', cfg.temp_quota_mb ?? 500);
        setV('stg-att-quota', cfg.attachments_quota_mb ?? 2048);
        setV('stg-lowdisk-gb', cfg.low_disk_threshold_gb ?? 5);
    } catch (_) {}
}

async function saveStorageSettingsUI() {
    await fetch('/api/storage/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            auto_clean: Boolean(document.getElementById('stg-autoclean-chk')?.checked),
            grace_period_hours: Number(document.getElementById('stg-grace-hours')?.value || 24),
            idle_timeout_min: Number(document.getElementById('stg-idle-min')?.value || 30),
            temp_quota_mb: Number(document.getElementById('stg-temp-quota')?.value || 500),
            attachments_quota_mb: Number(document.getElementById('stg-att-quota')?.value || 2048),
            low_disk_threshold_gb: Number(document.getElementById('stg-lowdisk-gb')?.value || 5),
        })
    });
    loadStorageSettingsUI();
}

async function clearTempStorageNow() {
    const res = await fetch('/api/storage/clear-temp', { method: 'POST' });
    const d = await res.json().catch(() => ({}));
    showToast(`Freed ${formatBytesHuman(d.freed_bytes || 0)}`);
    loadStorageSettingsUI();
}

async function emptyTrashStorageNow() {
    const res = await fetch('/api/storage/empty-trash', { method: 'POST' });
    const d = await res.json().catch(() => ({}));
    showToast(`Trash emptied (${formatBytesHuman(d.freed_bytes || 0)} freed)`);
    loadStorageSettingsUI();
}

async function clearAllAgentStorageConfirm() {
    const stRes = await fetch('/api/storage/status');
    const st = await stRes.json().catch(() => ({}));
    const ok = await showConfirmDialog({
        title: 'Clear All Managed Agent Data?',
        subtitle: formatBytesHuman(st.total_managed_bytes || 0) + ' managed data',
        message: 'This will remove all temp files, session brain files, chat attachments, and trash inside ShiroHaru storage. Your project files are never touched.',
        confirmText: 'Clear All',
        cancelText: t('cancel'),
        isDanger: true,
        icon: 'ph-trash'
    });
    if (!ok) return;
    const res = await fetch('/api/storage/clear-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-shiro-confirmed': 'true' },
        body: JSON.stringify({ confirmed: true })
    });
    const d = await res.json().catch(() => ({}));
    showToast(`Cleared agent storage (${formatBytesHuman(d.freed_bytes || 0)} freed)`);
    loadStorageSettingsUI();
}

// --- Phase 8.7: Settings -> Browsers & Browser Panel Target Selector ---
async function loadBrowsersSettingsUI() {
    try {
        const res = await fetch('/api/browsers?session_id=' + encodeURIComponent(activeSessionId || 'default'));
        if (!res.ok) return;
        const d = await res.json();
        const listEl = document.getElementById('browsers-detected-list');
        const selEl = document.getElementById('rvp-browser-target');
        const sys = Array.isArray(d.system) ? d.system : [];
        if (listEl) {
            listEl.innerHTML = sys.length === 0
                ? '<div class="ag-row-desc">No system browsers detected yet. Click Re-scan.</div>'
                : sys.map(b => `
                    <div class="br-detected-row">
                        <div>
                            <div style="font-size:13px;font-weight:600;">${escapeHtml(b.name)} ${b.is_default ? '<span class="badge-active" style="font-size:10px;margin-left:6px;">Default</span>' : ''}</div>
                            <div style="font-size:11.5px;color:var(--text-secondary);">v${escapeHtml(b.version || 'unknown')} · ${escapeHtml(b.engine)} · ${b.control_level === 'automation_cdp' ? 'CDP Automation (Level B)' : 'Launch-only (Level A)'}</div>
                        </div>
                    </div>
                `).join('');
        }
        if (selEl) {
            const curTarget = d.session_target?.target === 'system' ? ('system:' + (d.session_target.browser || 'default')) : 'embedded';
            selEl.innerHTML = '<option value="embedded">Built-in Browser</option>' + sys.map(b =>
                `<option value="system:${escapeHtml(b.id)}">${escapeHtml(b.name)}${b.is_default ? ' (Default)' : ''}</option>`
            ).join('');
            selEl.value = curTarget;
        }
        const prefs = d.prefs || {};
        if (document.getElementById('br-default-target')) document.getElementById('br-default-target').value = prefs.default_target || 'embedded';
        if (document.getElementById('br-profile-mode')) document.getElementById('br-profile-mode').value = prefs.profile_mode || 'isolated';
        if (document.getElementById('br-allow-system')) document.getElementById('br-allow-system').checked = prefs.allow_system_browsers !== false;
        if (document.getElementById('br-keep-logins')) document.getElementById('br-keep-logins').checked = Boolean(prefs.keep_logins);
        if (document.getElementById('br-adblock-enabled')) document.getElementById('br-adblock-enabled').checked = prefs.adblock_enabled !== false;
        if (d.active_cdp) syncBrowserCdpBadge({ target: 'system', browser: d.active_cdp.browser_name, control_level: 'automation_cdp' });
    } catch (_) {}
}

async function rescanSystemBrowsers() {
    await fetch('/api/browsers/rescan', { method: 'POST' });
    await loadBrowsersSettingsUI();
    showToast('Browser list refreshed');
}

async function saveBrowsersPrefsUI() {
    await fetch('/api/browsers/prefs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            default_target: document.getElementById('br-default-target')?.value || 'embedded',
            profile_mode: document.getElementById('br-profile-mode')?.value || 'isolated',
            allow_system_browsers: Boolean(document.getElementById('br-allow-system')?.checked),
            keep_logins: Boolean(document.getElementById('br-keep-logins')?.checked),
            adblock_enabled: Boolean(document.getElementById('br-adblock-enabled')?.checked),
        })
    });
    loadBrowsersSettingsUI();
}

async function onBrowserPanelTargetChange(val) {
    const isSys = String(val || '').startsWith('system:');
    await fetch('/api/browsers/target', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            session_id: activeSessionId || 'default',
            target: isSys ? 'system' : 'embedded',
            browser: isSys ? val.slice(7) : '',
        })
    });
    showToast(isSys ? `Browser target: ${val.slice(7)}` : 'Browser target: Built-in');
}

function syncBrowserCdpBadge(info) {
    const badge = document.getElementById('rvp-browser-cdp-badge');
    const txt = document.getElementById('rvp-browser-cdp-text');
    if (!badge) return;
    if (info && info.target === 'system' && info.control_level === 'automation_cdp') {
        if (txt) txt.textContent = `Agent controlling ${info.browser || 'System Browser'}`;
        badge.classList.remove('hidden');
    } else {
        badge.classList.add('hidden');
    }
}

async function stopActiveCdpBrowser() {
    await fetch('/api/browsers/stop-cdp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: activeSessionId || 'default' })
    });
    syncBrowserCdpBadge(null);
    showToast('Detached & closed system browser CDP session');
}

// Wire Electron IPC auth callback & webview download events
if (window.shiroDesktop) {
    if (typeof window.shiroDesktop.onAuthCallback === 'function') {
        window.shiroDesktop.onAuthCallback((payload) => {
            if (payload && payload.ok === false) {
                handleLlmErrorAction({ code: payload.code || 'AUTH_FAILED', message: payload.error || 'Login gagal.', action: payload.action || 'relogin' });
                return;
            }
            if (payload && payload.entitlements_state) {
                shiroEntitlementsState = payload.entitlements_state;
                renderCommercialModelUI();
            }
            if (typeof loadAuthSession === 'function') loadAuthSession();
            if (typeof loadProviderSettings === 'function') loadProviderSettings();
            if (typeof loadProjectsList === 'function') loadProjectsList();
            if (typeof loadSessions === 'function') loadSessions();
        });
    }
    if (typeof window.shiroDesktop.onEntitlementsChanged === 'function') {
        window.shiroDesktop.onEntitlementsChanged((st) => {
            shiroEntitlementsState = st || null;
            renderCommercialModelUI();
        });
    }
    if (typeof window.shiroDesktop.onWebviewDownload === 'function') {
        window.shiroDesktop.onWebviewDownload((rec) => {
            if (rec && rec.status === 'blocked') {
                showToast('Blocked unsafe download: ' + (rec.filename || rec.error || ''));
            } else if (rec && rec.status === 'completed' && rec.attachment) {
                showToast('Downloaded & verified: ' + rec.filename);
            }
        });
    }
}
setTimeout(() => {
    if (typeof loadBrowsersSettingsUI === 'function') loadBrowsersSettingsUI();
    if (typeof loadGeminiBridgeStatus === 'function') loadGeminiBridgeStatus(false);
}, 900);

window.addEventListener('online', () => {
    renderCommercialModelUI();
    if (typeof syncEntitlementsAccess === 'function') syncEntitlementsAccess(null, true);
});
window.addEventListener('offline', () => {
    renderCommercialModelUI();
});




(function shiroDesktopOverlayGuard() {
  if (window.__shiroDesktopOverlayGuardInstalled) return;
  window.__shiroDesktopOverlayGuardInstalled = true;

  function syncOverlays() {
    try {
      const splash = document.getElementById('startup-splash');
      if (splash) {
        splash.classList.add('is-hidden');
        splash.style.setProperty('display', 'none', 'important');
        splash.style.setProperty('pointer-events', 'none', 'important');
        splash.style.setProperty('visibility', 'hidden', 'important');
        splash.style.setProperty('opacity', '0', 'important');
      }
      const sb = document.getElementById('sidebar-backdrop');
      if (sb) {
        if (sb.classList.contains('is-open')) {
          sb.classList.remove('hidden');
          sb.style.removeProperty('pointer-events');
        } else {
          sb.classList.add('hidden');
          sb.style.setProperty('pointer-events', 'none', 'important');
        }
      }
      document.querySelectorAll('.modal-backdrop, .image-lightbox-backdrop, .shiro-lightbox-backdrop, .ag-ssh-modal-backdrop, .ag-composer-env-menu, .ag-composer-project-menu, .ag-move-project-popover, .ag-model-menu, .ag-usage-popover, .dt-menu-dropdown, .chat-actions-dropdown, .composer-plus-menu, .composer-autocomplete-menu, .tab-content, .right-view-panel, .pinned-drawer').forEach((el) => {
        el.style.removeProperty('pointer-events');
      });
    } catch (_) {}
  }

  function bindMissingControlsOnly() {
    const sidebarSettingsBtn = document.getElementById('sidebar-settings-btn');
    if (sidebarSettingsBtn && !sidebarSettingsBtn.getAttribute('onclick') && sidebarSettingsBtn.dataset.shiroGuardBound !== '1') {
      sidebarSettingsBtn.dataset.shiroGuardBound = '1';
      sidebarSettingsBtn.addEventListener('click', () => {
        syncOverlays();
        if (typeof openSettings === 'function') openSettings();
      });
    }
    const closeSettingsBtn = document.getElementById('close-settings');
    if (closeSettingsBtn && !closeSettingsBtn.getAttribute('onclick') && closeSettingsBtn.dataset.shiroGuardBound !== '1') {
      closeSettingsBtn.dataset.shiroGuardBound = '1';
      closeSettingsBtn.addEventListener('click', () => {
        if (typeof closeSettings === 'function') closeSettings();
      });
    }
  }

  window.addEventListener('pointerdown', syncOverlays, true);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      syncOverlays();
      bindMissingControlsOnly();
      setTimeout(syncOverlays, 250);
    }, { once: true });
  } else {
    syncOverlays();
    bindMissingControlsOnly();
    setTimeout(syncOverlays, 250);
  }
  window.addEventListener('load', () => {
    syncOverlays();
    bindMissingControlsOnly();
  }, { once: true });
})();

(function initWebShellMode() {
  if (typeof document === 'undefined' || !document.body) return;
  function applyWebShellCopy() {
    if (!document.body.classList.contains('web-shell')) return;
    const isEn = (typeof currentLang !== 'undefined' && currentLang === 'en');
    const heroSub = document.querySelector('#chat-start-hero .hero-subtitle');
    if (heroSub) {
      heroSub.textContent = isEn ? 'Intelligent Multi-Modal AI Assistant' : 'Asisten AI Cerdas & Multi-Modal';
    }
    const inputEl = document.getElementById('user-input');
    if (inputEl) {
      inputEl.placeholder = isEn ? 'Ask anything or attach a file...' : 'Tanya apa saja atau lampirkan file...';
    }
    const accNav = document.querySelector('#settings-modal-tabs .tab-btn[data-tab="account"] span');
    if (accNav) accNav.textContent = isEn ? 'Profile' : 'Profil';
    const modelNav = document.querySelector('#settings-modal-tabs .tab-btn[data-tab="model"] span');
    if (modelNav) modelNav.textContent = isEn ? 'Models' : 'Model';
    const wic = document.getElementById('web-theme-icon');
    if (wic && window.ShiroTheme && typeof window.ShiroTheme.isLightActive === 'function') {
      wic.className = window.ShiroTheme.isLightActive() ? 'ph ph-sun' : 'ph ph-moon';
    }
    const optSub = document.querySelector('#application-tab [data-i18n="optional_features_sub"]');
    if (optSub) {
      optSub.textContent = isEn
        ? 'Optional modules stay disabled by default for a clean web workspace.'
        : 'Modul opsional dinonaktifkan secara default agar tampilan web tetap bersih.';
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      applyWebShellCopy();
      setTimeout(applyWebShellCopy, 300);
    }, { once: true });
  } else {
    applyWebShellCopy();
    setTimeout(applyWebShellCopy, 300);
  }
  window.addEventListener('load', applyWebShellCopy, { once: true });
})();

async function loadAiErrorLogs() {
    const listEl = document.getElementById('ai-error-logs-list');
    const countEl = document.getElementById('ai-error-logs-count');
    if (!listEl) return;
    try {
        const res = await fetch('/api/error-logs?limit=100');
        if (!res.ok) {
            listEl.innerHTML = '<div class="ag-row-desc" style="padding:8px 0;">Log error belum tersedia di mode ini.</div>';
            return;
        }
        const data = await res.json();
        const logs = Array.isArray(data.logs) ? data.logs : [];
        if (countEl) countEl.textContent = String(logs.length);
        if (logs.length === 0) {
            listEl.innerHTML = `<div class="ag-row-desc" style="padding:8px 0;">${currentLang === 'en' ? 'No AI errors recorded yet.' : 'Belum ada error AI tercatat.'}</div>`;
            return;
        }
        listEl.innerHTML = logs.map(item => {
            const ts = item.timestamp ? new Date(item.timestamp).toLocaleString() : '-';
            const modelLbl = `${item.model || 'unknown'}${item.variant ? ` (${item.variant})` : ''}`;
            const metaParts = [
                escapeHtml(ts),
                escapeHtml(modelLbl),
                item.tier ? `tier=${escapeHtml(item.tier)}` : '',
                item.route ? `route=${escapeHtml(item.route)}` : '',
                item.status !== null && item.status !== undefined ? `HTTP ${escapeHtml(String(item.status))}` : '',
                item.tool ? `tool=${escapeHtml(item.tool)}` : '',
                item.step ? `step=${escapeHtml(item.step)}` : '',
            ].filter(Boolean).join(' · ');
            return `<div class="ai-err-log-item">
                <div class="ai-err-log-meta">
                    <span class="ai-err-log-code">${escapeHtml(item.code || 'ERROR')}</span>
                    <span>${metaParts}</span>
                </div>
                <div class="ai-err-log-msg">${escapeHtml(item.message || '')}</div>
            </div>`;
        }).join('');
    } catch (e) {
        listEl.innerHTML = `<div class="ag-row-desc" style="padding:8px 0;">Gagal memuat log error: ${escapeHtml(e.message || String(e))}</div>`;
    }
}

async function clearAiErrorLogs() {
    try {
        const res = await fetch('/api/error-logs/clear', { method: 'POST' });
        if (!res.ok) {
            showToast('Gagal menghapus log error AI.');
            return;
        }
        await loadAiErrorLogs();
        showToast(currentLang === 'en' ? 'AI error logs cleared.' : 'Log error AI dibersihkan.');
    } catch (e) {
        showToast((currentLang === 'en' ? 'Failed to clear AI error logs: ' : 'Gagal menghapus log error AI: ') + (e.message || e));
    }
}

async function exportAiErrorLogs(format = 'json') {
    const fmt = String(format || 'json').toLowerCase() === 'txt' ? 'txt' : 'json';
    try {
        const res = await fetch(`/api/error-logs/export?format=${fmt}`);
        if (!res.ok) {
            showToast(currentLang === 'en' ? 'Failed to export AI error logs.' : 'Gagal mengekspor log error AI.');
            return;
        }
        const content = await res.text();
        const blob = new Blob([content], { type: fmt === 'txt' ? 'text/plain;charset=utf-8' : 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `shiroharu-ai-errors-${new Date().toISOString().replace(/[:.]/g, '-')}.${fmt}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(currentLang === 'en' ? `AI error logs exported (.${fmt}).` : `Log error AI diekspor (.${fmt}).`);
    } catch (e) {
        showToast((currentLang === 'en' ? 'Failed to export AI error logs: ' : 'Gagal mengekspor log error AI: ') + (e.message || e));
    }
}
