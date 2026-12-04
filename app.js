/**
 * Factory Break Time Alert System
 * Main Application Logic
 * Updated: v1.7 - Living Nature Day-Cycle Scene, 5-Slot Milestone Timeline & 24/7 Reliability
 */

const DEFAULT_SLOTS = [
    { id: 'slot_0800', time: '08:00', name: 'เข้างานเช้า', type: 'work' },
    { id: 'slot_1200', time: '12:00', name: 'พักเที่ยง', type: 'break' },
    { id: 'slot_1300', time: '13:00', name: 'เข้างานบ่าย', type: 'work' },
    { id: 'slot_1700', time: '17:00', name: 'พักเบรค', type: 'break' },
    { id: 'slot_1730', time: '17:30', name: 'เข้างานเย็น', type: 'work' }
];

const DEFAULT_SETTINGS = {
    theme: 'light',
    volume: 100,
    soundStart: 'project_bell2', // Used for 'break' slots
    soundEnd: 'project_bell3',   // Used for 'work' slots
    notify: true,
    autoFullscreen: false,
    motionEnabled: true,
    autoDismissSeconds: 45
};

// Maximum grace window (ms) to catch an alarm if browser throttled timers
const TRIGGER_GRACE_WINDOW_MS = 120 * 1000;

class AlarmManager {
    constructor(options = {}) {
        this.nowProvider = options.nowProvider || (() => new Date());
        this.autoStart = options.autoStart !== false;

        this.slots = this.loadSlots();
        this.settings = this.loadSettings();

        // Runtime State
        this.audioCtx = null;
        this.audioUnlocked = false;
        this.isPlaying = false;
        this.isOverlayOpen = false;
        this.previewingSoundId = null;
        this.alarmAudio = typeof Audio !== 'undefined' ? new Audio() : null;
        if (this.alarmAudio) {
            this.alarmAudio.preload = 'auto';
        }
        this.autoDismissTimer = null;
        this.autoDismissCountdownInterval = null;
        this.synthInterval = null;
        this.wakeLock = null;
        this.pendingDeleteId = null;
        this.pendingReset = false;
        this.toastTimer = null;
        this.lastTimelineSignature = '';

        // Track triggered slot keys ("YYYY-MM-DD|HH:MM") so each slot fires at most once per day
        this.triggeredSlotKeys = new Set();
        this.currentDateKey = null;

        // Sound Library (Custom uploaded base64 MP3s in LocalStorage)
        this.soundLibrary = this.loadSoundLibrary();

        // Built-in Project Sounds
        this.projectSounds = [
            { id: 'project_bell2', name: '🔔 Bell Ringing 2 (เสียงกริ่งพัก)', src: 'sounds/bell_ringing_2.mp3', isProject: true },
            { id: 'project_bell3', name: '🔔 Bell Ringing 3 (เสียงกริ่งเข้างาน)', src: 'sounds/bell_ringing_3.mp3', isProject: true }
        ];

        this.dom = this.resolveDom();

        if (this.autoStart && typeof document !== 'undefined') {
            this.init();
        }
    }

    resolveDom() {
        if (typeof document === 'undefined') return {};
        return {
            clock: document.getElementById('main-clock'),
            date: document.getElementById('main-date'),
            headerClock: document.getElementById('header-clock'),
            audioStatusBadge: document.getElementById('audio-status-badge'),
            audioUnlockBanner: document.getElementById('audio-unlock-banner'),
            unlockAudioBtn: document.getElementById('unlock-audio-btn'),
            nextEventLabel: document.getElementById('next-event-label'),
            nextEventName: document.getElementById('next-event-name'),
            nextEventTime: document.getElementById('next-event-time'),
            countdown: document.getElementById('countdown'),
            breakList: document.getElementById('break-list'),
            soundStartSelect: document.getElementById('sound-start-select'),
            soundEndSelect: document.getElementById('sound-end-select'),
            testStartSoundBtn: document.getElementById('test-start-sound'),
            testEndSoundBtn: document.getElementById('test-end-sound'),
            libraryUpload: document.getElementById('library-upload'),
            themeToggle: document.getElementById('theme-toggle'),
            sunIcon: document.getElementById('sun-icon'),
            moonIcon: document.getElementById('moon-icon'),
            alarmOverlay: document.getElementById('alarm-overlay'),
            alarmTitle: document.getElementById('alarm-title'),
            alarmSubtitle: document.getElementById('alarm-subtitle'),
            alarmAutoCloseHint: document.getElementById('alarm-auto-close-hint'),
            markerContainer: document.getElementById('progress-markers'),
            dayProgress: document.getElementById('day-progress'),
            progressStartLabel: document.getElementById('progress-start-label'),
            progressEndLabel: document.getElementById('progress-end-label'),
            progressText: document.getElementById('progress-text'),
            statusBadge: document.getElementById('status-badge'),
            statusBadgeText: document.getElementById('status-badge-text'),
            statusBg: document.getElementById('status-bg'),
            natureScene: document.getElementById('nature-scene'),
            sceneDayArt: document.getElementById('scene-day-art'),
            sceneNightArt: document.getElementById('scene-night-art'),
            sunCore: document.getElementById('sun-core'),
            sunGlow: document.getElementById('sun-glow'),
            breakCoffeeArt: document.getElementById('break-coffee-art'),
            slotTimeline: document.getElementById('slot-timeline'),
            motionToggle: document.getElementById('motion-toggle'),
            autoDismissSelect: document.getElementById('auto-dismiss-select'),
            toast: document.getElementById('app-toast')
        };
    }

    // --- Initialization ---

    init() {
        this.seedPassedSlotsOnBoot(this.nowProvider());
        this.requestNotificationPermission();
        this.renderSlots();
        this.applyTheme();
        this.renderSoundOptions();
        this.setupEventListeners();
        this.setupAudioLifecycle();
        this.requestWakeLock();
        this.startClock();
        this.updateSystemStatus();
        this.handleCrossTabSync();
    }

    /**
     * Marks slots strictly earlier than the current minute today as already passed
     * so opening/refreshing the page mid-day does not retroactively fire past alarms.
     */
    seedPassedSlotsOnBoot(now) {
        const dateKey = this.formatDateKey(now);
        this.currentDateKey = dateKey;
        const currentMinutes = now.getHours() * 60 + now.getMinutes();

        this.slots.forEach(slot => {
            const slotMinutes = this.parseTime(slot.time);
            if (slotMinutes < currentMinutes) {
                this.triggeredSlotKeys.add(`${dateKey}|${slot.time}`);
            }
        });
    }

    // --- Audio Unlock & Wake Lock Lifecycle ---

    setupAudioLifecycle() {
        this.tryUnlockAudio(false);

        const onUserGesture = () => {
            this.tryUnlockAudio(true);
        };

        document.addEventListener('click', onUserGesture, { passive: true });
        document.addEventListener('keydown', onUserGesture, { passive: true });
        document.addEventListener('touchstart', onUserGesture, { passive: true });

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                this.updateTime();
                this.updateSystemStatus();
                this.requestWakeLock();
            }
        });

        window.addEventListener('focus', () => {
            this.updateTime();
            this.updateSystemStatus();
        });
    }

    async tryUnlockAudio(fromGesture = false) {
        if (this.audioUnlocked && this.audioCtx && this.audioCtx.state === 'running') {
            this.updateAudioStatusUI(true);
            return true;
        }

        try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (AudioContextClass && !this.audioCtx) {
                this.audioCtx = new AudioContextClass();
            }

            if (this.audioCtx && this.audioCtx.state === 'suspended') {
                await this.audioCtx.resume();
            }

            const hasActivation = Boolean(
                fromGesture ||
                (typeof navigator !== 'undefined' && navigator.userActivation && navigator.userActivation.hasBeenActive)
            );

            if (this.audioCtx && this.audioCtx.state === 'running' && (hasActivation || !fromGesture)) {
                this.playSilentOscillator();
                if (hasActivation) this.primeAudioElement();
                this.audioUnlocked = true;
                this.updateAudioStatusUI(true);
                return true;
            }
        } catch (err) {
            // Expected prior to first user interaction when autoplay policy is strict
        }

        this.audioUnlocked = false;
        this.updateAudioStatusUI(false);
        return false;
    }

    primeAudioElement() {
        if (!this.alarmAudio || this.isPlaying) return;
        const defaultSound = this.projectSounds[0];
        if (defaultSound && !this.alarmAudio.src) {
            this.alarmAudio.src = defaultSound.src;
            this.alarmAudio.load();
        }
    }

    playSilentOscillator() {
        if (!this.audioCtx || this.audioCtx.state !== 'running') return;
        try {
            const osc = this.audioCtx.createOscillator();
            const gain = this.audioCtx.createGain();
            gain.gain.value = 0.00001;
            osc.connect(gain);
            gain.connect(this.audioCtx.destination);
            osc.start();
            osc.stop(this.audioCtx.currentTime + 0.05);
        } catch (_) {
            // Ignore oscillator errors
        }
    }

    updateAudioStatusUI(unlocked) {
        if (this.dom.audioUnlockBanner) {
            this.dom.audioUnlockBanner.classList.toggle('hidden', unlocked);
        }
        if (this.dom.audioStatusBadge) {
            if (unlocked) {
                this.dom.audioStatusBadge.textContent = '🔊 เสียงพร้อมทำงาน';
                this.dom.audioStatusBadge.className = [
                    'inline-flex items-center min-h-[28px] text-xs font-semibold px-3 py-1 rounded-full cursor-default select-none',
                    'bg-emerald-100 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100'
                ].join(' ');
            } else {
                this.dom.audioStatusBadge.textContent = '🔇 คลิกเพื่อเปิดเสียง';
                this.dom.audioStatusBadge.className = [
                    'inline-flex items-center min-h-[28px] text-xs font-semibold px-3 py-1 rounded-full cursor-pointer animate-pulse-soft',
                    'bg-amber-200 text-amber-950 dark:bg-amber-800 dark:text-amber-50 hover:bg-amber-300'
                ].join(' ');
            }
        }
    }

    async requestWakeLock() {
        if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
        try {
            if (this.wakeLock) return;
            this.wakeLock = await navigator.wakeLock.request('screen');
            this.wakeLock.addEventListener('release', () => {
                this.wakeLock = null;
            });
        } catch (_) {
            // Ignore WakeLock errors on unsupported contexts
        }
    }

    requestNotificationPermission() {
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => { });
        }
    }

    // --- Data Management & Migration ---

    loadSlots() {
        if (typeof localStorage === 'undefined') {
            return DEFAULT_SLOTS.map(s => ({ ...s }));
        }

        try {
            const storedSlots = localStorage.getItem('factory_slots');
            if (storedSlots) {
                const parsed = JSON.parse(storedSlots);
                if (Array.isArray(parsed)) {
                    return this.normalizeAndSortSlots(parsed);
                }
            }

            // Backward-compatible migration from v1.5 factory_breaks
            const legacyBreaks = localStorage.getItem('factory_breaks');
            if (legacyBreaks) {
                const parsedLegacy = JSON.parse(legacyBreaks);
                if (Array.isArray(parsedLegacy) && parsedLegacy.length > 0) {
                    const migrated = this.migrateLegacyBreaks(parsedLegacy);
                    localStorage.setItem('factory_slots', JSON.stringify(migrated));
                    return migrated;
                }
            }
        } catch (err) {
            console.error('Failed to load schedule slots, using defaults:', err);
        }

        return DEFAULT_SLOTS.map(s => ({ ...s }));
    }

    migrateLegacyBreaks(legacyBreaks) {
        const byTime = new Map();
        const inferTypeFromName = (name, fallback) => {
            const text = String(name || '');
            if (/เข้างาน|เริ่มงาน|กลับเข้างาน|work/i.test(text)) return 'work';
            if (/พัก|เบรค|เที่ยง|break|lunch/i.test(text)) return 'break';
            return fallback;
        };

        legacyBreaks.forEach((item, idx) => {
            if (item && this.isValidTime(item.start)) {
                const startType = inferTypeFromName(item.name, 'break');
                byTime.set(item.start, {
                    id: `migrated_start_${item.id || idx}`,
                    time: item.start,
                    name: String(item.name || 'เวลาพัก').trim(),
                    type: startType
                });
            }
        });

        legacyBreaks.forEach((item, idx) => {
            if (item && this.isValidTime(item.end) && item.end !== item.start && !byTime.has(item.end)) {
                byTime.set(item.end, {
                    id: `migrated_end_${item.id || idx}`,
                    time: item.end,
                    name: `เข้างาน (หลัง${String(item.name || 'พัก').trim()})`,
                    type: 'work'
                });
            }
        });

        return this.normalizeAndSortSlots(Array.from(byTime.values()));
    }

    normalizeAndSortSlots(list) {
        return list
            .filter(item => item && this.isValidTime(item.time) && String(item.name || '').trim().length > 0)
            .map((item, idx) => ({
                id: String(item.id || `slot_${Date.now()}_${idx}`),
                time: this.normalizeTimeString(item.time),
                name: String(item.name).trim(),
                type: item.type === 'work' ? 'work' : 'break'
            }))
            .sort((a, b) => this.parseTime(a.time) - this.parseTime(b.time));
    }

    getPreferredDefaultTheme() {
        if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
            return 'dark';
        }
        return 'light';
    }

    loadSettings() {
        const defaultWithSystemTheme = {
            ...DEFAULT_SETTINGS,
            theme: this.getPreferredDefaultTheme()
        };
        if (typeof localStorage === 'undefined') {
            return defaultWithSystemTheme;
        }
        try {
            const stored = localStorage.getItem('factory_settings');
            if (stored) {
                const parsed = JSON.parse(stored);
                return {
                    ...defaultWithSystemTheme,
                    ...parsed,
                    volume: Number.isFinite(Number(parsed.volume))
                        ? Math.min(100, Math.max(0, Number(parsed.volume)))
                        : 100,
                    autoDismissSeconds: Number.isFinite(Number(parsed.autoDismissSeconds))
                        ? Math.min(180, Math.max(10, Number(parsed.autoDismissSeconds)))
                        : DEFAULT_SETTINGS.autoDismissSeconds
                };
            }
        } catch (err) {
            console.error('Failed to load settings, using defaults:', err);
        }
        return defaultWithSystemTheme;
    }

    loadSoundLibrary() {
        if (typeof localStorage === 'undefined') return [];
        try {
            const stored = localStorage.getItem('factory_sound_library');
            const parsed = stored ? JSON.parse(stored) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            console.error('Failed to load sound library:', e);
            return [];
        }
    }

    saveSlots(notifySync = true) {
        this.slots = this.normalizeAndSortSlots(this.slots);
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('factory_slots', JSON.stringify(this.slots));
        }
        if (notifySync) this.triggerSyncEvent();
        this.renderSlots();
        this.updateSystemStatus();
    }

    saveSettings(notifySync = true) {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('factory_settings', JSON.stringify(this.settings));
        }
        if (notifySync) this.triggerSyncEvent();
        this.applyTheme();
    }

    saveLibrary(notifySync = true) {
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('factory_sound_library', JSON.stringify(this.soundLibrary));
            }
            if (notifySync) this.triggerSyncEvent();
            this.renderSoundOptions();
            return true;
        } catch (e) {
            this.showToast('พื้นที่จัดเก็บเต็ม ไม่สามารถบันทึกไฟล์เสียงเพิ่มได้ (สูงสุด ~2MB)', 'error');
            return false;
        }
    }

    // --- Cross-Tab Sync ---

    triggerSyncEvent() {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('factory_sync_timestamp', String(Date.now()));
        }
    }

    handleCrossTabSync() {
        if (typeof window === 'undefined') return;
        window.addEventListener('storage', (e) => {
            if (e.key === 'factory_sync_timestamp') {
                this.slots = this.loadSlots();
                this.settings = this.loadSettings();
                this.soundLibrary = this.loadSoundLibrary();

                this.renderSlots();
                this.applyTheme();
                this.renderSoundOptions();
                this.updateSystemStatus();
            }
        });
    }

    // --- Sound Logic & Fallback ---

    renderSoundOptions() {
        if (!this.dom.soundStartSelect || !this.dom.soundEndSelect) return;
        const allSounds = [...this.projectSounds, ...this.soundLibrary];

        const populate = (select, selectedValue) => {
            select.replaceChildren();
            allSounds.forEach(s => {
                const opt = document.createElement('option');
                opt.value = s.id;
                opt.textContent = s.name;
                opt.selected = (s.id === selectedValue);
                select.appendChild(opt);
            });
            if (!allSounds.some(s => s.id === selectedValue) && allSounds.length > 0) {
                select.value = allSounds[0].id;
            }
        };

        populate(this.dom.soundStartSelect, this.settings.soundStart);
        populate(this.dom.soundEndSelect, this.settings.soundEnd);
    }

    handleUpload(file) {
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) {
            this.showToast('ไฟล์มีขนาดใหญ่เกิน 2MB กรุณาเลือกไฟล์ที่สั้นลง', 'error');
            if (this.dom.libraryUpload) this.dom.libraryUpload.value = '';
            return;
        }

        const reader = new FileReader();
        reader.onload = (e) => {
            const base64 = e.target.result;
            const newSound = {
                id: 'custom_' + Date.now(),
                name: `📁 ${file.name}`,
                data: base64,
                isProject: false
            };
            this.soundLibrary.push(newSound);
            if (this.saveLibrary()) {
                this.showToast(`เพิ่มเสียง "${file.name}" ในคลังเรียบร้อยแล้ว`, 'success');
            } else {
                this.soundLibrary.pop();
            }
            if (this.dom.libraryUpload) this.dom.libraryUpload.value = '';
        };
        reader.readAsDataURL(file);
    }

    findSoundById(soundId) {
        let sound = this.projectSounds.find(s => s.id === soundId);
        if (!sound) sound = this.soundLibrary.find(s => s.id === soundId);
        if (!sound && this.projectSounds.length > 0) {
            sound = this.projectSounds[0];
        }
        return sound || null;
    }

    async playAlarmSound(soundId, options = {}) {
        const autoDismissOnEnd = options.autoDismissOnEnd !== false;

        // Toggle off if clicking preview button while same preview is playing
        if (!autoDismissOnEnd && this.isPlaying && this.previewingSoundId === soundId && !this.isOverlayOpen) {
            this.stopSound();
            this.updatePreviewButtonsUI();
            return false;
        }

        this.stopSound({ keepAutoDismiss: autoDismissOnEnd });
        this.isPlaying = true;
        this.previewingSoundId = autoDismissOnEnd ? null : soundId;
        this.updatePreviewButtonsUI();

        const vol = Math.min(1, Math.max(0, Number(this.settings.volume) / 100));
        const sound = this.findSoundById(soundId);

        if (!sound || !this.alarmAudio) {
            this.playSynthBellFallback(vol, autoDismissOnEnd);
            return false;
        }

        const src = sound.isProject ? sound.src : sound.data;
        const audio = this.alarmAudio;
        audio.onended = null;
        audio.onerror = null;
        audio.onloadedmetadata = null;

        audio.src = src;
        audio.volume = vol;
        audio.currentTime = 0;

        if (autoDismissOnEnd) {
            audio.onloadedmetadata = () => {
                if (!audio.paused && Number.isFinite(audio.duration) && audio.duration > 0) {
                    const computedMs = Math.ceil((audio.duration + 3) * 1000);
                    if (computedMs > this.getAutoDismissMs()) {
                        this.scheduleAutoDismiss(Math.min(180000, computedMs));
                    }
                }
            };
        }

        audio.onended = () => {
            this.isPlaying = false;
            this.previewingSoundId = null;
            this.updatePreviewButtonsUI();
            if (autoDismissOnEnd) {
                this.dismissAlarm();
            }
        };

        audio.onerror = () => {
            console.warn('Audio element error, switching to synthesized bell fallback');
            this.playSynthBellFallback(vol, autoDismissOnEnd);
        };

        try {
            const playPromise = audio.play();
            if (playPromise && typeof playPromise.then === 'function') {
                await playPromise;
            }
            this.audioUnlocked = true;
            this.updateAudioStatusUI(true);
            return true;
        } catch (err) {
            console.warn('Audio play blocked or failed:', err);
            audio.onloadedmetadata = null;
            audio.onended = null;
            audio.onerror = null;
            if (err && err.name === 'NotAllowedError') {
                this.audioUnlocked = false;
                this.updateAudioStatusUI(false);
            }
            this.playSynthBellFallback(vol, autoDismissOnEnd);
            return false;
        }
    }

    /**
     * Synthesizes a dual-tone factory chime via Web Audio API if MP3 playback fails.
     * Never blocks auto-dismiss if Web Audio is also suspended.
     */
    playSynthBellFallback(vol, autoDismissOnEnd) {
        if (!this.audioCtx || this.audioCtx.state !== 'running') {
            this.isPlaying = false;
            this.previewingSoundId = null;
            this.updatePreviewButtonsUI();
            return;
        }

        let rings = 0;
        const maxRings = autoDismissOnEnd ? 5 : 2;

        const ringOnce = () => {
            if (!this.isPlaying || rings >= maxRings) {
                if (this.synthInterval) {
                    clearInterval(this.synthInterval);
                    this.synthInterval = null;
                }
                this.isPlaying = false;
                this.previewingSoundId = null;
                this.updatePreviewButtonsUI();
                if (autoDismissOnEnd && rings >= maxRings) {
                    this.dismissAlarm();
                }
                return;
            }
            rings += 1;
            try {
                const now = this.audioCtx.currentTime;
                const osc = this.audioCtx.createOscillator();
                const gain = this.audioCtx.createGain();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(880, now);
                osc.frequency.setValueAtTime(660, now + 0.35);
                gain.gain.setValueAtTime(Math.max(0.01, vol * 0.6), now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 1.1);
                osc.connect(gain);
                gain.connect(this.audioCtx.destination);
                osc.start(now);
                osc.stop(now + 1.1);
            } catch (_) {
                // Ignore synth errors
            }
        };

        ringOnce();
        this.synthInterval = setInterval(ringOnce, 1400);
    }

    stopSound(options = {}) {
        const keepAutoDismiss = Boolean(options.keepAutoDismiss);
        this.isPlaying = false;
        this.previewingSoundId = null;

        if (this.synthInterval) {
            clearInterval(this.synthInterval);
            this.synthInterval = null;
        }

        if (this.alarmAudio) {
            try {
                this.alarmAudio.onended = null;
                this.alarmAudio.onerror = null;
                this.alarmAudio.onloadedmetadata = null;
                this.alarmAudio.pause();
                this.alarmAudio.currentTime = 0;
            } catch (_) {
                // Ignore pause errors in headless environments
            }
        }

        if (!keepAutoDismiss) {
            this.clearAutoDismiss();
        }
        this.updatePreviewButtonsUI();
    }

    updatePreviewButtonsUI() {
        if (this.dom.testStartSoundBtn) {
            const active = this.isPlaying && this.previewingSoundId === this.settings.soundStart && !this.isOverlayOpen;
            this.dom.testStartSoundBtn.textContent = active ? '⏹' : '▶';
        }
        if (this.dom.testEndSoundBtn) {
            const active = this.isPlaying && this.previewingSoundId === this.settings.soundEnd && !this.isOverlayOpen;
            this.dom.testEndSoundBtn.textContent = active ? '⏹' : '▶';
        }
    }

    // --- Guaranteed Auto-Dismiss Timer ---

    getAutoDismissMs() {
        const secs = Number(this.settings.autoDismissSeconds) || DEFAULT_SETTINGS.autoDismissSeconds;
        return Math.min(180, Math.max(10, secs)) * 1000;
    }

    scheduleAutoDismiss(durationMs) {
        this.clearAutoDismiss();
        const safeMs = Number(durationMs) > 0 ? Number(durationMs) : this.getAutoDismissMs();
        const deadline = Date.now() + safeMs;

        const updateHint = () => {
            if (!this.dom.alarmAutoCloseHint || !this.isOverlayOpen) return;
            const remainingSec = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
            this.dom.alarmAutoCloseHint.textContent =
                `หน้าต่างนี้จะปิดอัตโนมัติเมื่อเสียงจบ หรือภายใน ${remainingSec} วินาที`;
        };

        updateHint();
        this.autoDismissCountdownInterval = setInterval(updateHint, 1000);
        this.autoDismissTimer = setTimeout(() => {
            this.dismissAlarm();
        }, safeMs);
    }

    clearAutoDismiss() {
        if (this.autoDismissTimer) {
            clearTimeout(this.autoDismissTimer);
            this.autoDismissTimer = null;
        }
        if (this.autoDismissCountdownInterval) {
            clearInterval(this.autoDismissCountdownInterval);
            this.autoDismissCountdownInterval = null;
        }
    }

    // --- Core Clock, Schedule Evaluation & Drift-Proof Trigger ---

    startClock() {
        this.updateTime();
        this.timerInterval = setInterval(() => {
            this.updateTime();
            this.updateSystemStatus();
        }, 1000);
    }

    stopClock() {
        if (this.timerInterval) {
            clearInterval(this.timerInterval);
            this.timerInterval = null;
        }
    }

    updateTime(customNow) {
        const now = customNow || this.nowProvider();
        if (this.dom.clock) {
            this.dom.clock.textContent = now.toLocaleTimeString('th-TH', { hour12: false });
        }
        if (this.dom.headerClock) {
            this.dom.headerClock.textContent = now.toLocaleTimeString('th-TH', { hour12: false });
        }
        if (this.dom.date) {
            this.dom.date.textContent = now.toLocaleDateString('th-TH', {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
                year: 'numeric'
            });
        }
    }

    /**
     * Pure state calculation for any timestamp `now`.
     * Determines active mode ('work' | 'break'), active slot, and next upcoming slot (today or tomorrow).
     */
    computeScheduleState(now) {
        const sorted = this.slots;
        if (!sorted || sorted.length === 0) {
            return {
                mode: 'work',
                currentSlot: null,
                nextSlot: null,
                nextTargetDate: null,
                isNextTomorrow: false
            };
        }

        const currentSecondsOfDay = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
        let currentSlot = null;
        let nextSlot = null;
        let isNextTomorrow = false;

        for (const slot of sorted) {
            const slotSeconds = this.parseTime(slot.time) * 60;
            if (currentSecondsOfDay >= slotSeconds) {
                currentSlot = slot;
            } else if (!nextSlot) {
                nextSlot = slot;
            }
        }

        // After the last slot of today, wrap around to tomorrow's first slot
        if (!nextSlot) {
            nextSlot = sorted[0];
            isNextTomorrow = true;
        }

        const [nextHour, nextMin] = nextSlot.time.split(':').map(Number);
        const nextTargetDate = new Date(now.getTime());
        if (isNextTomorrow) {
            nextTargetDate.setDate(nextTargetDate.getDate() + 1);
        }
        nextTargetDate.setHours(nextHour, nextMin, 0, 0);

        let mode = 'work';
        if (currentSlot && currentSlot.type === 'break') {
            // Safety cap: if a break is the final slot of the day with no work slot after it,
            // return to normal mode after 60 minutes so the screen does not stay red overnight.
            const breakStartSec = this.parseTime(currentSlot.time) * 60;
            if (isNextTomorrow && (currentSecondsOfDay - breakStartSec) >= 3600) {
                mode = 'work';
            } else {
                mode = 'break';
            }
        }

        return {
            mode,
            currentSlot,
            nextSlot,
            nextTargetDate,
            isNextTomorrow
        };
    }

    updateSystemStatus(customNow) {
        const now = customNow || this.nowProvider();
        const dateKey = this.formatDateKey(now);

        // Prune previous days' trigger keys on midnight rollover
        if (this.currentDateKey !== dateKey) {
            this.currentDateKey = dateKey;
            for (const key of Array.from(this.triggeredSlotKeys)) {
                if (!key.startsWith(`${dateKey}|`)) {
                    this.triggeredSlotKeys.delete(key);
                }
            }
        }

        this.checkAlarmTriggers(now, dateKey);

        const state = this.computeScheduleState(now);
        this.renderDashboardState(state, now);
        this.updateProgressBar(now.getHours() * 60 + now.getMinutes());
    }

    /**
     * Checks whether any slot should fire right now using a 2-minute grace window
     * instead of `seconds === 0`, preventing missed alarms when browsers throttle timers.
     */
    checkAlarmTriggers(now, dateKey = this.formatDateKey(now)) {
        const nowMs = now.getTime();
        let slotToTrigger = null;

        for (const slot of this.slots) {
            const key = `${dateKey}|${slot.time}`;
            if (this.triggeredSlotKeys.has(key)) continue;

            const [h, m] = slot.time.split(':').map(Number);
            const target = new Date(now.getTime());
            target.setHours(h, m, 0, 0);
            const diffMs = nowMs - target.getTime();

            if (diffMs >= 0 && diffMs <= TRIGGER_GRACE_WINDOW_MS) {
                this.triggeredSlotKeys.add(key);
                slotToTrigger = slot;
            }
        }

        if (slotToTrigger) {
            this.triggerAlarm(slotToTrigger);
        }
    }

    computeDayPhase(now, mode) {
        if (mode === 'break') return 'break';
        const hour = now.getHours();
        if (hour >= 19 || hour < 6) return 'night';
        if (hour >= 17) return 'evening';
        return 'day';
    }

    updateAmbientScene(state, now) {
        const motionOn = this.settings.motionEnabled !== false;
        const phase = this.computeDayPhase(now, state.mode);
        const hour = now.getHours();
        const isNightSky = hour >= 19 || hour < 6;

        if (this.dom.natureScene) {
            this.dom.natureScene.classList.toggle('hidden', !motionOn);
        }
        if (this.dom.breakCoffeeArt) {
            const showCup = motionOn && phase === 'break';
            this.dom.breakCoffeeArt.classList.toggle('hidden', !showCup);
            this.dom.breakCoffeeArt.classList.toggle('flex', showCup);
        }
        if (this.dom.sceneDayArt) {
            this.dom.sceneDayArt.classList.toggle('hidden', isNightSky);
        }
        if (this.dom.sceneNightArt) {
            this.dom.sceneNightArt.classList.toggle('hidden', !isNightSky);
        }
        if (this.dom.sunCore && this.dom.sunGlow) {
            const isEvening = phase === 'evening';
            this.dom.sunCore.setAttribute('fill', isEvening ? '#ea580c' : '#f59e0b');
            this.dom.sunGlow.setAttribute('fill', isEvening ? '#fb923c' : '#fbbf24');
        }
    }

    renderSlotTimeline(state) {
        if (!this.dom.slotTimeline || typeof document === 'undefined') return;

        const { mode, currentSlot, nextSlot, isNextTomorrow } = state;
        const signature = [
            mode,
            currentSlot ? currentSlot.id : 'none',
            nextSlot ? nextSlot.id : 'none',
            isNextTomorrow ? 'tmr' : 'tdy',
            this.slots.map(s => `${s.id}:${s.time}:${s.name}:${s.type}`).join('|')
        ].join('::');

        if (this.lastTimelineSignature === signature) return;
        this.lastTimelineSignature = signature;

        this.dom.slotTimeline.replaceChildren();
        if (this.slots.length === 0) return;

        const currentMin = currentSlot ? this.parseTime(currentSlot.time) : -1;

        this.slots.forEach(slot => {
            const pill = document.createElement('div');
            const slotMin = this.parseTime(slot.time);
            const isCurrent = Boolean(currentSlot && currentSlot.id === slot.id);
            const isNext = Boolean(nextSlot && nextSlot.id === slot.id);
            const isDone = !isCurrent && currentMin >= 0 && slotMin < currentMin;

            let statusPrefix = '';
            let pillClasses = [
                'rounded-xl px-2.5 py-2 border text-left transition-colors duration-300 shadow-sm'
            ];

            if (isCurrent) {
                if (mode === 'break') {
                    statusPrefix = '☕ ';
                    pillClasses.push(
                        'bg-red-100 text-red-950 border-red-500 ring-2 ring-red-400/50',
                        'dark:bg-red-900 dark:text-red-50 dark:border-red-400'
                    );
                } else {
                    statusPrefix = '● ';
                    pillClasses.push(
                        'bg-emerald-100 text-emerald-950 border-emerald-600 ring-2 ring-emerald-400/40',
                        'dark:bg-emerald-900 dark:text-emerald-50 dark:border-emerald-400'
                    );
                }
            } else if (isNext && !isNextTomorrow) {
                statusPrefix = '▶ ';
                pillClasses.push(
                    'bg-blue-100 text-blue-950 border-blue-500 ring-2 ring-blue-400/40',
                    'dark:bg-blue-900 dark:text-blue-50 dark:border-blue-400'
                );
            } else if (isNext && isNextTomorrow) {
                statusPrefix = '▶ ';
                pillClasses.push(
                    'bg-blue-50 text-blue-950 border-blue-400',
                    'dark:bg-blue-950 dark:text-blue-100 dark:border-blue-500'
                );
            } else if (isDone) {
                statusPrefix = '✓ ';
                pillClasses.push(
                    'bg-emerald-50/90 text-emerald-900 border-emerald-300',
                    'dark:bg-emerald-950/70 dark:text-emerald-100 dark:border-emerald-700'
                );
            } else {
                pillClasses.push(
                    'bg-white/90 text-gray-800 border-gray-300',
                    'dark:bg-gray-800/90 dark:text-gray-100 dark:border-gray-600'
                );
            }

            pill.className = pillClasses.join(' ');

            const timeRow = document.createElement('div');
            timeRow.className = 'font-mono text-xs font-bold leading-tight';
            timeRow.textContent = isNext && isNextTomorrow
                ? `${statusPrefix}${slot.time} (พรุ่งนี้)`
                : `${statusPrefix}${slot.time}`;

            const nameRow = document.createElement('div');
            nameRow.className = 'text-xs font-semibold truncate mt-0.5';
            nameRow.textContent = slot.name;

            pill.appendChild(timeRow);
            pill.appendChild(nameRow);
            this.dom.slotTimeline.appendChild(pill);
        });
    }

    renderDashboardState(state, now) {
        if (!this.dom.statusBadge) return;

        const { mode, currentSlot, nextSlot, nextTargetDate, isNextTomorrow } = state;
        const setBadgeLabel = (txt) => {
            if (this.dom.statusBadgeText) this.dom.statusBadgeText.textContent = txt;
            else this.dom.statusBadge.textContent = txt;
        };

        if (mode === 'break' && currentSlot) {
            this.currentStatus = 'break';
            this.updateThemeColors('break');
            setBadgeLabel(`🛑 ช่วงเวลาพัก: ${currentSlot.name}`);
            this.dom.statusBadge.className = [
                'inline-flex items-center gap-2.5 px-5 py-2 rounded-full text-base font-bold mb-5 shadow-sm animate-pulse-soft',
                'bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100'
            ].join(' ');

            if (this.dom.nextEventLabel) this.dom.nextEventLabel.textContent = 'หมดเวลาพัก / รอบถัดไป';
            if (nextSlot) {
                this.dom.nextEventName.textContent = nextSlot.name;
                this.dom.nextEventTime.textContent = isNextTomorrow
                    ? `เวลา ${nextSlot.time} น. (พรุ่งนี้)`
                    : `เวลา ${nextSlot.time} น.`;
                this.dom.countdown.textContent = this.formatDuration(nextTargetDate.getTime() - now.getTime());
                this.dom.countdown.classList.add('text-red-600', 'dark:text-red-400');
            }
        } else {
            this.currentStatus = 'work';
            this.updateThemeColors('work');
            const statusLabel = currentSlot
                ? `🟢 เวลาทำงาน (${currentSlot.name})`
                : '🟢 รอเริ่มกะเช้า / เวลาปกติ';
            setBadgeLabel(statusLabel);
            this.dom.statusBadge.className = [
                'inline-flex items-center gap-2.5 px-5 py-2 rounded-full text-base font-bold mb-5 shadow-sm transition-colors duration-300',
                'bg-emerald-100 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100'
            ].join(' ');

            if (this.dom.nextEventLabel) this.dom.nextEventLabel.textContent = 'การแจ้งเตือนถัดไป';
            if (nextSlot && nextTargetDate) {
                this.dom.nextEventName.textContent = nextSlot.name;
                this.dom.nextEventTime.textContent = isNextTomorrow
                    ? `เวลา ${nextSlot.time} น. (พรุ่งนี้)`
                    : `เวลา ${nextSlot.time} น.`;
                this.dom.countdown.textContent = this.formatDuration(nextTargetDate.getTime() - now.getTime());
                this.dom.countdown.classList.remove('text-red-600', 'dark:text-red-400');
            } else {
                this.dom.nextEventName.textContent = 'ยังไม่ได้ตั้งเวลาแจ้งเตือน';
                this.dom.nextEventTime.textContent = 'กดปุ่ม ⚙️ มุมขวาบนเพื่อเพิ่มเวลา';
                this.dom.countdown.textContent = '--:--:--';
                this.dom.countdown.classList.remove('text-red-600', 'dark:text-red-400');
            }
        }

        this.updateAmbientScene(state, now);
        this.renderSlotTimeline(state);
    }

    updateThemeColors(mode) {
        const bg = this.dom.statusBg;
        if (!bg) return;
        if (mode === 'work') {
            bg.classList.remove('bg-red-500');
            bg.classList.add('bg-emerald-500');
        } else {
            bg.classList.remove('bg-emerald-500');
            bg.classList.add('bg-red-500');
        }
    }

    updateProgressBar(currentMinute) {
        if (!this.dom.dayProgress || !this.dom.progressText) return;

        let startDay = 8 * 60;
        let endDay = 17 * 60 + 30;
        let startLabel = '08:00';
        let endLabel = '17:30';

        if (this.slots.length >= 2) {
            const first = this.slots[0];
            const last = this.slots[this.slots.length - 1];
            const firstMin = this.parseTime(first.time);
            const lastMin = this.parseTime(last.time);
            if (lastMin > firstMin) {
                startDay = firstMin;
                endDay = lastMin;
                startLabel = first.time;
                endLabel = last.time;
            }
        }

        if (this.dom.progressStartLabel) this.dom.progressStartLabel.textContent = `เริ่ม ${startLabel}`;
        if (this.dom.progressEndLabel) this.dom.progressEndLabel.textContent = `สิ้นสุด ${endLabel}`;

        const total = Math.max(1, endDay - startDay);
        let progress = 0;
        if (currentMinute > startDay) {
            progress = ((currentMinute - startDay) / total) * 100;
        }
        progress = Math.min(100, Math.max(0, progress));

        this.dom.dayProgress.style.width = `${progress.toFixed(1)}%`;
        this.dom.progressText.textContent = `${Math.floor(progress)}% ของตารางเวลาวันนี้`;
    }

    // --- Alarm Overlay Presentation & Dismissal ---

    triggerAlarm(slot) {
        // Always clean up any previous stuck/active overlay before presenting the new slot
        this.stopSound();
        this.isOverlayOpen = true;

        const isBreak = slot.type === 'break';
        const title = isBreak ? `🛑 ${slot.name}` : `🟢 ${slot.name}`;
        const subtitle = isBreak
            ? `ถึงเวลาพักแล้ว (${slot.time} น.)`
            : `ถึงเวลาเข้างานแล้ว (${slot.time} น.)`;

        if (this.dom.alarmTitle) this.dom.alarmTitle.textContent = title;
        if (this.dom.alarmSubtitle) this.dom.alarmSubtitle.textContent = subtitle;

        if (this.dom.alarmOverlay) {
            this.dom.alarmOverlay.classList.remove('hidden', 'bg-red-600', 'bg-emerald-600');
            this.dom.alarmOverlay.classList.add('flex', isBreak ? 'bg-red-600' : 'bg-emerald-600');
        }

        if (this.settings.autoFullscreen && isBreak) {
            this.toggleFullscreen(true);
        }

        // CRITICAL: Always arm auto-dismiss timer BEFORE playing audio so a failed play() can never leave overlay stuck
        this.scheduleAutoDismiss(this.getAutoDismissMs());

        const soundId = isBreak ? this.settings.soundStart : this.settings.soundEnd;
        this.playAlarmSound(soundId, { autoDismissOnEnd: true });

        if (
            this.settings.notify &&
            typeof window !== 'undefined' &&
            'Notification' in window &&
            Notification.permission === 'granted'
        ) {
            try {
                new Notification(title, { body: subtitle });
            } catch (_) {
                // Ignore notification constructor restrictions on mobile browsers
            }
        }
    }

    dismissAlarm() {
        this.isOverlayOpen = false;
        if (this.dom.alarmOverlay) {
            this.dom.alarmOverlay.classList.add('hidden');
            this.dom.alarmOverlay.classList.remove('flex');
        }
        this.stopSound();
    }

    // --- Settings Drawer, Modals & CRUD ---

    openSettingsSecurely() {
        this.openSettingsPanel();
    }

    openSettingsPanel() {
        const panel = document.getElementById('settings-panel');
        const overlay = document.getElementById('sidebar-overlay');
        if (!panel || !overlay) return;
        panel.removeAttribute('inert');
        panel.classList.remove('translate-x-full');
        overlay.classList.remove('hidden');
        setTimeout(() => overlay.classList.remove('opacity-0'), 10);
    }

    closeSettingsPanel() {
        const panel = document.getElementById('settings-panel');
        const overlay = document.getElementById('sidebar-overlay');
        if (!panel || !overlay) return;
        panel.setAttribute('inert', '');
        panel.classList.add('translate-x-full');
        overlay.classList.add('opacity-0');
        setTimeout(() => overlay.classList.add('hidden'), 300);
    }

    toggleFullscreen(force = false) {
        if (typeof document === 'undefined') return;
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen().catch(() => { });
        } else if (!force) {
            document.exitFullscreen().catch(() => { });
        }
    }

    applyTheme() {
        if (typeof document === 'undefined') return;
        if (this.settings.theme === 'dark') {
            document.documentElement.classList.add('dark');
            if (this.dom.sunIcon) this.dom.sunIcon.classList.remove('hidden');
            if (this.dom.moonIcon) this.dom.moonIcon.classList.add('hidden');
        } else {
            document.documentElement.classList.remove('dark');
            if (this.dom.sunIcon) this.dom.sunIcon.classList.add('hidden');
            if (this.dom.moonIcon) this.dom.moonIcon.classList.remove('hidden');
        }

        const volSlider = document.getElementById('volume-slider');
        const volVal = document.getElementById('volume-val');
        const notifyToggle = document.getElementById('notify-toggle');
        const autoFs = document.getElementById('auto-fullscreen');

        if (volSlider) volSlider.value = this.settings.volume;
        if (volVal) volVal.textContent = `${this.settings.volume}%`;
        const motionOn = this.settings.motionEnabled !== false;
        document.documentElement.classList.toggle('motion-paused', !motionOn);

        if (notifyToggle) notifyToggle.checked = Boolean(this.settings.notify);
        if (autoFs) autoFs.checked = Boolean(this.settings.autoFullscreen);
        if (this.dom.motionToggle) this.dom.motionToggle.checked = motionOn;
        if (this.dom.autoDismissSelect) {
            this.dom.autoDismissSelect.value = String(
                this.settings.autoDismissSeconds || DEFAULT_SETTINGS.autoDismissSeconds
            );
        }
    }

    renderSlots() {
        if (!this.dom.breakList) return;
        this.dom.breakList.replaceChildren();
        if (this.dom.markerContainer) this.dom.markerContainer.replaceChildren();

        this.slots = this.normalizeAndSortSlots(this.slots);
        const template = document.getElementById('break-item-template');
        if (!template) return;

        if (this.slots.length === 0) {
            const empty = document.createElement('div');
            empty.className = [
                'text-xs text-center text-gray-500 dark:text-gray-400 py-4 px-2',
                'border border-dashed border-gray-300 dark:border-gray-600 rounded-lg'
            ].join(' ');
            empty.textContent = 'ยังไม่มีรายการเวลาแจ้งเตือน กด "+ เพิ่มเวลาเตือน" หรือ "โหลดค่ามาตรฐาน 5 รอบ"';
            this.dom.breakList.appendChild(empty);
            return;
        }

        const startDay = this.slots.length >= 2 ? this.parseTime(this.slots[0].time) : 8 * 60;
        const endDay = this.slots.length >= 2
            ? this.parseTime(this.slots[this.slots.length - 1].time)
            : 17 * 60 + 30;
        const span = Math.max(1, endDay - startDay);

        this.slots.forEach(slot => {
            const clone = template.content.cloneNode(true);
            const card = clone.querySelector('.break-item');
            const isBreak = slot.type === 'break';

            if (card) {
                card.classList.remove('border-blue-500', 'border-emerald-500', 'border-red-500');
                card.classList.add(isBreak ? 'border-red-500' : 'border-emerald-500');
            }

            const nameEl = clone.querySelector('.break-name');
            const timeEl = clone.querySelector('.slot-time');
            const badgeEl = clone.querySelector('.slot-type-badge');
            const editBtn = clone.querySelector('.edit-btn');
            const deleteBtn = clone.querySelector('.delete-btn');

            if (nameEl) nameEl.textContent = slot.name;
            if (timeEl) timeEl.textContent = `${slot.time} น.`;
            if (badgeEl) {
                badgeEl.textContent = isBreak ? 'พักเบรค' : 'เข้างาน';
                badgeEl.className = isBreak
                    ? 'slot-type-badge text-[11px] font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300'
                    : 'slot-type-badge text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300';
            }

            if (editBtn) {
                editBtn.setAttribute('aria-label', `แก้ไข ${slot.name} (${slot.time})`);
                editBtn.title = `แก้ไข ${slot.name} (${slot.time})`;
                editBtn.onclick = () => this.openEditModal(slot);
            }
            if (deleteBtn) {
                deleteBtn.setAttribute('aria-label', `ลบ ${slot.name} (${slot.time})`);
                deleteBtn.title = `ลบ ${slot.name} (${slot.time})`;
                deleteBtn.onclick = () => this.handleDeleteSlotClick(slot.id, deleteBtn);
            }

            this.dom.breakList.appendChild(clone);

            if (this.dom.markerContainer && this.slots.length >= 2) {
                const pos = ((this.parseTime(slot.time) - startDay) / span) * 100;
                if (pos >= 0 && pos <= 100) {
                    const marker = document.createElement('div');
                    marker.className = `absolute top-0 bottom-0 w-0.5 ${isBreak ? 'bg-red-500/70' : 'bg-emerald-500/70'}`;
                    marker.style.left = `${pos}%`;
                    marker.title = `${slot.time} - ${slot.name}`;
                    this.dom.markerContainer.appendChild(marker);
                }
            }
        });
    }

    handleDeleteSlotClick(id, btnEl) {
        if (this.pendingDeleteId !== id) {
            this.pendingDeleteId = id;
            btnEl.textContent = 'ยืนยันลบ?';
            btnEl.classList.add('text-xs', 'font-bold', 'text-red-600', 'px-2');
            setTimeout(() => {
                if (this.pendingDeleteId === id) {
                    this.pendingDeleteId = null;
                    this.renderSlots();
                }
            }, 3500);
            return;
        }
        this.pendingDeleteId = null;
        this.deleteSlot(id);
        this.showToast('ลบรายการเวลาแจ้งเตือนแล้ว', 'info');
    }

    setupEventListeners() {
        const byId = (id) => document.getElementById(id);

        if (byId('settings-btn')) byId('settings-btn').onclick = () => this.openSettingsSecurely();
        if (byId('close-settings')) byId('close-settings').onclick = () => this.closeSettingsPanel();
        if (byId('sidebar-overlay')) byId('sidebar-overlay').onclick = () => this.closeSettingsPanel();

        if (this.dom.unlockAudioBtn) {
            this.dom.unlockAudioBtn.onclick = () => {
                this.tryUnlockAudio(true);
                this.showToast('ปลดล็อกระบบเสียงแจ้งเตือนเรียบร้อยแล้ว', 'success');
            };
        }
        if (this.dom.audioStatusBadge) {
            this.dom.audioStatusBadge.onclick = () => {
                if (!this.audioUnlocked) {
                    this.tryUnlockAudio(true);
                    this.showToast('ปลดล็อกระบบเสียงแจ้งเตือนเรียบร้อยแล้ว', 'success');
                }
            };
        }

        if (this.dom.themeToggle) {
            this.dom.themeToggle.onclick = () => {
                this.settings.theme = this.settings.theme === 'light' ? 'dark' : 'light';
                this.saveSettings();
            };
        }
        if (byId('fullscreen-btn')) byId('fullscreen-btn').onclick = () => this.toggleFullscreen();
        if (byId('add-break-btn')) byId('add-break-btn').onclick = () => this.openAddModal();

        if (byId('preset-slots-btn')) {
            byId('preset-slots-btn').onclick = () => {
                this.applyDefaultPresetSlots();
            };
        }

        if (byId('modal-cancel')) byId('modal-cancel').onclick = () => this.closeModal();
        if (byId('modal-backdrop')) byId('modal-backdrop').onclick = () => this.closeModal();

        if (byId('break-form')) {
            byId('break-form').onsubmit = (e) => {
                e.preventDefault();
                this.submitSlotForm();
            };
        }

        if (byId('dismiss-alarm')) byId('dismiss-alarm').onclick = () => this.dismissAlarm();

        if (byId('volume-slider')) {
            byId('volume-slider').oninput = (e) => {
                this.settings.volume = Number(e.target.value);
                if (byId('volume-val')) byId('volume-val').textContent = `${this.settings.volume}%`;
                if (this.alarmAudio && this.isPlaying) {
                    this.alarmAudio.volume = this.settings.volume / 100;
                }
                this.saveSettings();
            };
        }

        if (this.dom.soundStartSelect) {
            this.dom.soundStartSelect.onchange = (e) => {
                this.settings.soundStart = e.target.value;
                this.saveSettings();
            };
        }
        if (this.dom.soundEndSelect) {
            this.dom.soundEndSelect.onchange = (e) => {
                this.settings.soundEnd = e.target.value;
                this.saveSettings();
            };
        }
        if (this.dom.testStartSoundBtn) {
            this.dom.testStartSoundBtn.onclick = () => {
                this.playAlarmSound(this.settings.soundStart, { autoDismissOnEnd: false });
            };
        }
        if (this.dom.testEndSoundBtn) {
            this.dom.testEndSoundBtn.onclick = () => {
                this.playAlarmSound(this.settings.soundEnd, { autoDismissOnEnd: false });
            };
        }
        if (this.dom.libraryUpload) {
            this.dom.libraryUpload.onchange = (e) => this.handleUpload(e.target.files[0]);
        }
        if (byId('notify-toggle')) {
            byId('notify-toggle').onchange = (e) => {
                this.settings.notify = e.target.checked;
                if (this.settings.notify) this.requestNotificationPermission();
                this.saveSettings();
            };
        }
        if (byId('auto-fullscreen')) {
            byId('auto-fullscreen').onchange = (e) => {
                this.settings.autoFullscreen = e.target.checked;
                this.saveSettings();
            };
        }
        if (this.dom.motionToggle) {
            this.dom.motionToggle.onchange = (e) => {
                this.settings.motionEnabled = e.target.checked;
                this.saveSettings();
                this.updateSystemStatus();
            };
        }
        if (this.dom.autoDismissSelect) {
            this.dom.autoDismissSelect.onchange = (e) => {
                this.settings.autoDismissSeconds = Number(e.target.value) || DEFAULT_SETTINGS.autoDismissSeconds;
                this.saveSettings();
                this.showToast(`ตั้งเวลาปิดหน้าแจ้งเตือนอัตโนมัติ ${this.settings.autoDismissSeconds} วินาที`, 'success');
            };
        }

        const resetBtn = byId('reset-data');
        if (resetBtn) {
            resetBtn.onclick = () => {
                if (!this.pendingReset) {
                    this.pendingReset = true;
                    resetBtn.textContent = 'คลิกซ้ำอีกครั้งเพื่อยืนยันรีเซ็ตข้อมูลทั้งหมด';
                    resetBtn.classList.add('font-bold');
                    setTimeout(() => {
                        if (this.pendingReset) {
                            this.pendingReset = false;
                            resetBtn.textContent = 'รีเซ็ตข้อมูลทั้งหมดกลับเป็นค่าเริ่มต้น';
                            resetBtn.classList.remove('font-bold');
                        }
                    }, 4000);
                    return;
                }
                localStorage.clear();
                location.reload();
            };
        }

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (this.isOverlayOpen) {
                    this.dismissAlarm();
                } else {
                    this.closeModal();
                    this.closeSettingsPanel();
                }
            }
        });
    }

    applyDefaultPresetSlots() {
        this.slots = DEFAULT_SLOTS.map(s => ({ ...s }));
        this.triggeredSlotKeys.clear();
        this.seedPassedSlotsOnBoot(this.nowProvider());
        this.saveSlots();
        this.showToast('โหลดตารางมาตรฐาน 5 รอบ (08:00 - 17:30) เรียบร้อยแล้ว', 'success');
    }

    suggestNextAvailableTime() {
        const candidates = ['10:00', '10:30', '15:00', '15:30', '18:00', '20:00'];
        const used = new Set(this.slots.map(s => s.time));
        return candidates.find(t => !used.has(t)) || '';
    }

    openAddModal() {
        document.getElementById('modal-title').textContent = 'เพิ่มเวลาแจ้งเตือน';
        document.getElementById('edit-id').value = '';
        document.getElementById('slot-time-input').value = this.suggestNextAvailableTime();
        document.getElementById('slot-type-input').value = 'break';
        document.getElementById('slot-name-input').value = '';
        this.setSlotFormError('');
        this.showModal();
        setTimeout(() => document.getElementById('slot-time-input').focus(), 50);
    }

    openEditModal(slot) {
        document.getElementById('modal-title').textContent = 'แก้ไขเวลาแจ้งเตือน';
        document.getElementById('edit-id').value = slot.id;
        document.getElementById('slot-time-input').value = slot.time;
        document.getElementById('slot-type-input').value = slot.type;
        document.getElementById('slot-name-input').value = slot.name;
        this.setSlotFormError('');
        this.showModal();
    }

    setSlotFormError(msg) {
        const errEl = document.getElementById('slot-form-error');
        if (!errEl) return;
        if (msg) {
            errEl.textContent = msg;
            errEl.classList.remove('hidden');
        } else {
            errEl.textContent = '';
            errEl.classList.add('hidden');
        }
    }

    submitSlotForm() {
        const id = document.getElementById('edit-id').value;
        const time = this.normalizeTimeString(document.getElementById('slot-time-input').value);
        const type = document.getElementById('slot-type-input').value === 'work' ? 'work' : 'break';
        const name = document.getElementById('slot-name-input').value.trim();

        const validationError = this.validateSlotInput({ id, time, name, type });
        if (validationError) {
            this.setSlotFormError(validationError);
            return false;
        }

        if (id) {
            this.updateSlot(id, { time, name, type });
            this.showToast(`บันทึกการแก้ไข "${name} (${time})" แล้ว`, 'success');
        } else {
            this.addSlot({ time, name, type });
            this.showToast(`เพิ่มเวลาแจ้งเตือน "${name} (${time})" แล้ว`, 'success');
        }
        this.closeModal();
        return true;
    }

    validateSlotInput({ id, time, name }) {
        if (!this.isValidTime(time)) {
            return 'กรุณาระบุเวลาในรูปแบบ HH:MM เช่น 08:00';
        }
        if (!name) {
            return 'กรุณาระบุชื่อรายการแจ้งเตือน เช่น เข้างานเช้า หรือ พักเที่ยง';
        }
        const duplicate = this.slots.find(s => s.time === time && String(s.id) !== String(id || ''));
        if (duplicate) {
            return `เวลา ${time} ซ้ำกับรายการ "${duplicate.name}" กรุณาเลือกเวลาอื่นหรือแก้ไขรายการเดิม`;
        }
        return '';
    }

    showModal() {
        const modal = document.getElementById('break-modal');
        const content = document.getElementById('modal-content');
        if (!modal || !content) return;
        modal.classList.remove('hidden');
        setTimeout(() => content.classList.remove('scale-95', 'opacity-0'), 10);
    }

    closeModal() {
        const modal = document.getElementById('break-modal');
        const content = document.getElementById('modal-content');
        if (!modal || !content) return;
        content.classList.add('scale-95', 'opacity-0');
        setTimeout(() => modal.classList.add('hidden'), 200);
    }

    addSlot(data) {
        const newSlot = {
            id: 'slot_' + Date.now(),
            time: this.normalizeTimeString(data.time),
            name: String(data.name).trim(),
            type: data.type === 'work' ? 'work' : 'break'
        };
        this.slots.push(newSlot);
        const now = this.nowProvider();
        const dateKey = this.formatDateKey(now);
        const currentMinutes = now.getHours() * 60 + now.getMinutes();
        if (this.parseTime(newSlot.time) < currentMinutes) {
            this.triggeredSlotKeys.add(`${dateKey}|${newSlot.time}`);
        } else {
            this.triggeredSlotKeys.delete(`${dateKey}|${newSlot.time}`);
        }
        this.saveSlots();
    }

    updateSlot(id, data) {
        const idx = this.slots.findIndex(s => String(s.id) === String(id));
        if (idx === -1) return;
        const prevTime = this.slots[idx].time;
        const nextTime = this.normalizeTimeString(data.time);
        this.slots[idx] = {
            ...this.slots[idx],
            time: nextTime,
            name: String(data.name).trim(),
            type: data.type === 'work' ? 'work' : 'break'
        };

        const now = this.nowProvider();
        const dateKey = this.formatDateKey(now);
        if (prevTime !== nextTime) {
            this.triggeredSlotKeys.delete(`${dateKey}|${prevTime}`);
            const currentMinutes = now.getHours() * 60 + now.getMinutes();
            if (this.parseTime(nextTime) < currentMinutes) {
                this.triggeredSlotKeys.add(`${dateKey}|${nextTime}`);
            } else {
                this.triggeredSlotKeys.delete(`${dateKey}|${nextTime}`);
            }
        }
        this.saveSlots();
    }

    deleteSlot(id) {
        this.slots = this.slots.filter(s => String(s.id) !== String(id));
        this.saveSlots();
    }

    // --- Non-blocking Toast Feedback ---

    showToast(message, variant = 'info') {
        if (!this.dom.toast) return;
        if (this.toastTimer) clearTimeout(this.toastTimer);

        const colorMap = {
            success: 'bg-emerald-600 text-white',
            error: 'bg-red-600 text-white',
            info: 'bg-gray-800 text-white dark:bg-gray-700'
        };
        const baseCls = [
            'fixed bottom-5 left-1/2 -translate-x-1/2 z-[180] px-4 py-2.5 rounded-full',
            'text-sm font-medium shadow-lg transition-all duration-300',
            colorMap[variant] || colorMap.info
        ].join(' ');

        this.dom.toast.textContent = message;
        this.dom.toast.className = baseCls;
        this.dom.toast.classList.remove('hidden');

        this.toastTimer = setTimeout(() => {
            if (this.dom.toast) this.dom.toast.classList.add('hidden');
        }, 3200);
    }

    // --- Utilities ---

    isValidTime(t) {
        if (typeof t !== 'string') return false;
        return /^([01]\d|2[0-3]):([0-5]\d)$/.test(t.trim());
    }

    normalizeTimeString(t) {
        if (typeof t !== 'string') return '';
        const parts = t.trim().split(':');
        if (parts.length < 2) return '';
        const h = Number(parts[0]);
        const m = Number(parts[1]);
        if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return '';
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }

    parseTime(t) {
        const [h, m] = String(t).split(':').map(Number);
        return h * 60 + m;
    }

    formatDateKey(date) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    formatDuration(ms) {
        if (!Number.isFinite(ms) || ms < 0) return '00:00:00';
        const totalSeconds = Math.floor(ms / 1000);
        const s = totalSeconds % 60;
        const m = Math.floor(totalSeconds / 60) % 60;
        const h = Math.floor(totalSeconds / 3600);
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
}

if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
        if (!window.__DISABLE_AUTO_BOOT__) {
            window.app = new AlarmManager();
        }
    });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { AlarmManager, DEFAULT_SLOTS, DEFAULT_SETTINGS, TRIGGER_GRACE_WINDOW_MS };
}
