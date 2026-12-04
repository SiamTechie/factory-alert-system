const test = require('node:test');
const assert = require('node:assert/strict');
const { AlarmManager, DEFAULT_SLOTS } = require('../app.js');

function createMockDom() {
    const elements = new Map();
    const makeClassList = () => {
        const set = new Set();
        return {
            add: (...cls) => cls.forEach(c => set.add(c)),
            remove: (...cls) => cls.forEach(c => set.delete(c)),
            contains: (c) => set.has(c),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (set.has(c)) { set.delete(c); return false; }
                    set.add(c); return true;
                }
                if (force) set.add(c); else set.delete(c);
                return Boolean(force);
            }
        };
    };

    const makeEl = (id) => ({
        id,
        textContent: '',
        value: '',
        checked: false,
        className: '',
        style: {},
        children: [],
        attrs: {},
        classList: makeClassList(),
        appendChild(child) { this.children.push(child); },
        replaceChildren(...nodes) { this.children = [...nodes]; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        removeAttribute(k) { delete this.attrs[k]; },
        focus() {}
    });

    const ids = [
        'main-clock', 'main-date', 'header-clock', 'audio-status-badge',
        'audio-unlock-banner', 'unlock-audio-btn', 'next-event-label',
        'next-event-name', 'next-event-time', 'countdown', 'break-list',
        'sound-start-select', 'sound-end-select', 'test-start-sound',
        'test-end-sound', 'library-upload', 'theme-toggle', 'sun-icon',
        'moon-icon', 'alarm-overlay', 'alarm-title', 'alarm-subtitle',
        'alarm-auto-close-hint', 'progress-markers', 'day-progress',
        'progress-start-label', 'progress-end-label', 'progress-text',
        'status-badge', 'status-badge-text', 'status-bg', 'nature-scene',
        'scene-day-art', 'scene-night-art', 'sun-core', 'sun-glow',
        'break-coffee-art', 'slot-timeline', 'motion-toggle',
        'auto-dismiss-select', 'app-toast'
    ];
    ids.forEach(id => elements.set(id, makeEl(id)));
    elements.get('alarm-overlay').classList.add('hidden');
    elements.get('audio-unlock-banner').classList.add('hidden');

    return {
        elements,
        document: {
            visibilityState: 'visible',
            documentElement: { classList: makeClassList(), requestFullscreen: async () => {} },
            getElementById: (id) => elements.get(id) || null,
            createElement: (tag) => makeEl(tag),
            addEventListener: () => {}
        }
    };
}

function createMockStorage(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear()
    };
}

async function withBrowserMocks({ storageData = {}, audioPlayImpl, now = new Date('2026-12-03T07:00:00') }, fn) {
    const prevDoc = global.document;
    const prevWin = global.window;
    const prevStorageDesc = Object.getOwnPropertyDescriptor(global, 'localStorage');
    const prevAudio = global.Audio;

    const { elements, document } = createMockDom();
    const localStorage = createMockStorage(storageData);
    const playCalls = [];

    global.document = document;
    Object.defineProperty(global, 'localStorage', { value: localStorage, configurable: true, writable: true });
    global.window = {
        addEventListener: () => {},
        matchMedia: () => ({ matches: false })
    };
    global.Audio = class MockAudio {
        constructor() {
            this.src = '';
            this.volume = 1;
            this.currentTime = 0;
            this.duration = 5;
            this.onended = null;
            this.onerror = null;
            this.onloadedmetadata = null;
        }
        load() {}
        pause() {}
        play() {
            playCalls.push(this.src);
            if (audioPlayImpl) return audioPlayImpl(this);
            return Promise.resolve();
        }
    };

    let currentNow = new Date(now.getTime());
    const setNow = (isoOrDate) => {
        currentNow = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
    };

    try {
        return await fn({
            elements,
            localStorage,
            playCalls,
            setNow,
            nowProvider: () => currentNow
        });
    } finally {
        global.document = prevDoc;
        global.window = prevWin;
        if (prevStorageDesc) Object.defineProperty(global, 'localStorage', prevStorageDesc);
        else delete global.localStorage;
        global.Audio = prevAudio;
    }
}

test('1. Default schedule loads all 5 production factory slots in chronological order', () => {
    withBrowserMocks({}, ({ nowProvider }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        assert.equal(mgr.slots.length, 5);
        assert.deepEqual(
            mgr.slots.map(s => `${s.time}:${s.name}:${s.type}`),
            [
                '08:00:เข้างานเช้า:work',
                '12:00:พักเที่ยง:break',
                '13:00:เข้างานบ่าย:work',
                '17:00:พักเบรค:break',
                '17:30:เข้างานเย็น:work'
            ]
        );
        assert.equal(DEFAULT_SLOTS.length, 5);
    });
});

test('2. Overnight incident fix: failed 17:30 audio still auto-dismisses and next morning 08:00 rings cleanly', async () => {
    let blockEveningAudio = true;
    await withBrowserMocks({
        now: new Date('2026-12-03T17:29:59'),
        audioPlayImpl: async () => {
            if (blockEveningAudio) {
                const err = new Error('Autoplay blocked');
                err.name = 'NotAllowedError';
                throw err;
            }
        }
    }, async ({ elements, playCalls, setNow, nowProvider }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        mgr.dom = mgr.resolveDom();
        mgr.settings.autoDismissSeconds = 10; // Minimum clamped is 10s; we also test scheduleAutoDismiss(30)
        mgr.seedPassedSlotsOnBoot(nowProvider());

        // Trigger 17:30 evening slot while audio.play() rejects (onended will NEVER fire!)
        setNow('2026-12-03T17:30:00');
        mgr.updateSystemStatus();
        await new Promise(r => setTimeout(r, 10));

        assert.equal(mgr.isOverlayOpen, true);
        assert.equal(elements.get('alarm-overlay').classList.contains('hidden'), false);
        assert.ok(mgr.autoDismissTimer !== null, 'Safety autoDismissTimer must be armed even when play() fails');
        assert.equal(elements.get('audio-unlock-banner').classList.contains('hidden'), false, 'Audio unlock banner shown on NotAllowedError');

        // Fast-verify timer callback dismisses the stuck overlay automatically
        mgr.scheduleAutoDismiss(25);
        await new Promise(r => setTimeout(r, 50));
        assert.equal(mgr.isOverlayOpen, false, 'Overlay auto-dismissed before morning!');
        assert.equal(elements.get('alarm-overlay').classList.contains('hidden'), true);

        // Cross midnight into next morning 08:00 with audio unlocked
        blockEveningAudio = false;
        setNow('2026-12-04T00:00:05');
        mgr.updateSystemStatus();

        setNow('2026-12-04T08:00:02'); // Notice: second is 02, NOT 00!
        mgr.updateSystemStatus();
        await new Promise(r => setTimeout(r, 10));

        assert.equal(mgr.isOverlayOpen, true, 'Morning 08:00 alarm triggered cleanly');
        assert.equal(elements.get('alarm-title').textContent, '🟢 เข้างานเช้า');
        assert.equal(playCalls.length, 2, 'Both 17:30 attempt and 08:00 morning sound invoked play()');
        assert.ok(playCalls[1].includes('bell_ringing_3.mp3'), '08:00 work slot plays work sound');

        mgr.dismissAlarm();
    });
});

test('3. Even if an older overlay is still open right before 08:00, 08:00 overrides it and plays morning sound', async () => {
    await withBrowserMocks({ now: new Date('2026-12-03T07:59:00') }, async ({ elements, playCalls, setNow, nowProvider }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        mgr.dom = mgr.resolveDom();
        mgr.seedPassedSlotsOnBoot(nowProvider());

        // Simulate a lingering overlay open before 08:00
        mgr.triggerAlarm({ id: 'old', time: '17:30', name: 'ค้างจากเมื่อวาน', type: 'work' });
        assert.equal(mgr.isOverlayOpen, true);
        assert.equal(playCalls.length, 1);

        // 08:00 arrives
        setNow('2026-12-03T08:00:00');
        mgr.updateSystemStatus();
        await new Promise(r => setTimeout(r, 10));

        assert.equal(mgr.isOverlayOpen, true);
        assert.equal(elements.get('alarm-title').textContent, '🟢 เข้างานเช้า');
        assert.equal(playCalls.length, 2, '08:00 morning sound played despite prior open overlay');
        mgr.dismissAlarm();
    });
});

test('4. Timer throttling resilience: triggers when seconds !== 0 (up to 120s lag) and never double-fires', () => {
    withBrowserMocks({ now: new Date('2026-12-03T11:59:50') }, ({ playCalls, setNow, nowProvider }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        mgr.dom = mgr.resolveDom();
        mgr.seedPassedSlotsOnBoot(nowProvider());

        // Browser throttled tab for 75 seconds -> wakes up at 12:01:05 (missed 12:00:00!)
        setNow('2026-12-03T12:01:05');
        mgr.updateSystemStatus();
        assert.equal(playCalls.length, 1, '12:00 Lunch break triggered within 2-minute grace window');
        assert.ok(playCalls[0].includes('bell_ringing_2.mp3'), 'Break slot uses soundStart');

        // Subsequent ticks within same window must NOT fire again
        setNow('2026-12-03T12:01:06');
        mgr.updateSystemStatus();
        setNow('2026-12-03T12:01:45');
        mgr.updateSystemStatus();
        assert.equal(playCalls.length, 1, 'Did not double-trigger on subsequent ticks');

        mgr.dismissAlarm();
    });
});

test('5. Mid-day page reload seeds earlier slots so past alarms do not fire retroactively', () => {
    withBrowserMocks({ now: new Date('2026-12-03T08:01:10') }, ({ playCalls, nowProvider, setNow }) => {
        // User opens page freshly at 08:01:10 -> 08:00 (< 08:01) is seeded as already passed
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        mgr.dom = mgr.resolveDom();
        mgr.seedPassedSlotsOnBoot(nowProvider());
        mgr.updateSystemStatus();
        assert.equal(playCalls.length, 0, 'Past 08:00 slot does not fire when booting at 08:01');

        // Upcoming 12:00 slot still fires normally
        setNow('2026-12-03T12:00:04');
        mgr.updateSystemStatus();
        assert.equal(playCalls.length, 1, 'Upcoming 12:00 slot fires normally');
        mgr.dismissAlarm();
    });
});

test('6. 24/7 Dashboard state transitions across work, break, after-hours tomorrow countdown, and trailing break cap', () => {
    withBrowserMocks({ now: new Date('2026-12-03T07:30:00') }, ({ nowProvider, setNow }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        mgr.dom = mgr.resolveDom();

        // 07:30 -> waiting for 08:00 today
        let st = mgr.computeScheduleState(nowProvider());
        assert.equal(st.mode, 'work');
        assert.equal(st.nextSlot.time, '08:00');
        assert.equal(st.isNextTomorrow, false);
        assert.equal(mgr.formatDuration(st.nextTargetDate - nowProvider()), '00:30:00');

        // 12:15 -> active break (พักเที่ยง), counting down to 13:00
        setNow('2026-12-03T12:15:00');
        st = mgr.computeScheduleState(nowProvider());
        assert.equal(st.mode, 'break');
        assert.equal(st.currentSlot.name, 'พักเที่ยง');
        assert.equal(st.nextSlot.time, '13:00');
        assert.equal(mgr.formatDuration(st.nextTargetDate - nowProvider()), '00:45:00');

        // 20:00 -> work/after-hours, counting down 12h to 08:00 tomorrow
        setNow('2026-12-03T20:00:00');
        st = mgr.computeScheduleState(nowProvider());
        assert.equal(st.mode, 'work');
        assert.equal(st.nextSlot.time, '08:00');
        assert.equal(st.isNextTomorrow, true);
        assert.equal(mgr.formatDuration(st.nextTargetDate - nowProvider()), '12:00:00');

        // Trailing break safety cap: if last slot of day is 'break' at 17:00, after 60m (18:05) mode returns to 'work'
        mgr.slots = [{ id: 'only_break', time: '17:00', name: 'พักเย็น', type: 'break' }];
        setNow('2026-12-03T17:20:00');
        assert.equal(mgr.computeScheduleState(nowProvider()).mode, 'break');
        setNow('2026-12-03T18:05:00');
        assert.equal(mgr.computeScheduleState(nowProvider()).mode, 'work', 'Trailing break auto-reverts to work after 60m');
    });
});

test('7. Legacy factory_breaks migration, corrupted JSON resilience, duplicate validation, and zero-slot progress bar', () => {
    const legacy = JSON.stringify([
        { id: 1, name: 'พักเที่ยง', start: '12:00', end: '13:00' },
        { id: 2, name: 'พักเบรค', start: '17:00', end: '17:30' }
    ]);
    withBrowserMocks({ storageData: { factory_breaks: legacy } }, ({ nowProvider }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        assert.deepEqual(
            mgr.slots.map(s => `${s.time}:${s.type}`),
            ['12:00:break', '13:00:work', '17:00:break', '17:30:work']
        );

        // Duplicate validation rejects existing 12:00 for a new slot, but allows updating same slot id
        const dupErr = mgr.validateSlotInput({ id: '', time: '12:00', name: 'ซ้ำ' });
        assert.ok(dupErr.includes('ซ้ำกับรายการ'));
        const sameIdOk = mgr.validateSlotInput({ id: mgr.slots[0].id, time: '12:00', name: 'พักเที่ยงแก้ไข' });
        assert.equal(sameIdOk, '');

        // Empty schedule progress bar never produces NaN
        mgr.dom = mgr.resolveDom();
        mgr.slots = [];
        mgr.updateProgressBar(600);
        assert.ok(!mgr.dom.dayProgress.style.width.includes('NaN'));
    });

    // Corrupted JSON fallback test
    withBrowserMocks({ storageData: { factory_slots: '{bad-json', factory_settings: '{bad' } }, ({ nowProvider }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        assert.equal(mgr.slots.length, 5, 'Falls back to 5 default slots on corrupt JSON');
        assert.equal(mgr.settings.autoDismissSeconds, 45);
    });
});

test('8. Late onloadedmetadata firing after play() rejection never overwrites autoDismissTimer', async () => {
    let capturedAudio = null;
    await withBrowserMocks({
        audioPlayImpl: async (audioInstance) => {
            capturedAudio = audioInstance;
            audioInstance.paused = true;
            const err = new Error('Blocked');
            err.name = 'NotAllowedError';
            throw err;
        }
    }, async ({ nowProvider }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        mgr.dom = mgr.resolveDom();

        mgr.triggerAlarm({ id: 'slot_1730', time: '17:30', name: 'เข้างานเย็น', type: 'work' });
        mgr.scheduleAutoDismiss(30);
        await new Promise(r => setTimeout(r, 5));

        // Even if browser fires loadedmetadata late after play() rejected, handler is cleared / ignored
        assert.equal(capturedAudio.onloadedmetadata, null);
        await new Promise(r => setTimeout(r, 40));
        assert.equal(mgr.isOverlayOpen, false, 'Auto-dismiss completed on time without reset');
    });
});

test('9. Day-cycle ambient scene switches cleanly across morning, break, evening, night, and motion toggle', () => {
    withBrowserMocks({ now: new Date('2026-12-04T09:30:00') }, ({ elements, nowProvider, setNow }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        mgr.dom = mgr.resolveDom();
        mgr.seedPassedSlotsOnBoot(nowProvider());

        // 09:30 morning work -> day scene ON, night OFF, coffee OFF
        mgr.updateSystemStatus();
        assert.equal(elements.get('scene-day-art').classList.contains('hidden'), false);
        assert.equal(elements.get('scene-night-art').classList.contains('hidden'), true);
        assert.equal(elements.get('break-coffee-art').classList.contains('hidden'), true);
        assert.equal(elements.get('sun-core').attrs.fill, '#f59e0b');

        // 12:15 lunch break -> steaming coffee cup ON
        setNow('2026-12-04T12:15:00');
        mgr.seedPassedSlotsOnBoot(nowProvider());
        mgr.updateSystemStatus();
        assert.equal(elements.get('break-coffee-art').classList.contains('hidden'), false);

        // 17:45 evening work -> warm sunset tint
        setNow('2026-12-04T17:45:00');
        mgr.seedPassedSlotsOnBoot(nowProvider());
        mgr.updateSystemStatus();
        assert.equal(elements.get('sun-core').attrs.fill, '#ea580c');
        assert.equal(elements.get('break-coffee-art').classList.contains('hidden'), true);

        // 21:00 night -> stars ON, day sun OFF
        setNow('2026-12-04T21:00:00');
        mgr.updateSystemStatus();
        assert.equal(elements.get('scene-night-art').classList.contains('hidden'), false);
        assert.equal(elements.get('scene-day-art').classList.contains('hidden'), true);

        // Turning off motionEnabled hides ambient scene
        mgr.settings.motionEnabled = false;
        mgr.applyTheme();
        mgr.updateSystemStatus();
        assert.equal(elements.get('nature-scene').classList.contains('hidden'), true);
    });
});

test('10. 5-Slot Milestone Timeline renders active, completed, next, and tomorrow states without redundant DOM rebuilds', () => {
    withBrowserMocks({ now: new Date('2026-12-04T12:15:00') }, ({ elements, nowProvider, setNow }) => {
        const mgr = new AlarmManager({ autoStart: false, nowProvider });
        mgr.dom = mgr.resolveDom();
        mgr.seedPassedSlotsOnBoot(nowProvider());

        // 12:15 lunch break -> 08:00 done (✓), 12:00 active break (☕), 13:00 next (▶)
        mgr.updateSystemStatus();
        const timeline = elements.get('slot-timeline');
        assert.equal(timeline.children.length, 5);
        const firstRenderFirstNode = timeline.children[0];
        assert.equal(timeline.children[0].children[0].textContent, '✓ 08:00');
        assert.equal(timeline.children[1].children[0].textContent, '☕ 12:00');
        assert.equal(timeline.children[2].children[0].textContent, '▶ 13:00');

        // Next second (12:15:01) with identical slot state must NOT recreate DOM nodes
        setNow('2026-12-04T12:15:01');
        mgr.updateSystemStatus();
        assert.equal(timeline.children[0], firstRenderFirstNode, 'Timeline DOM nodes cached across ticks');

        // 20:00 after-hours -> 08:00 marked as tomorrow's next slot
        setNow('2026-12-04T20:00:00');
        mgr.seedPassedSlotsOnBoot(nowProvider());
        mgr.updateSystemStatus();
        assert.equal(timeline.children[0].children[0].textContent, '▶ 08:00 (พรุ่งนี้)');
        assert.equal(timeline.children[4].children[0].textContent, '● 17:30');
    });
});
