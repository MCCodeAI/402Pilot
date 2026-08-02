(() => {
  'use strict';

  const DATA = window.EXPERIMENT_DATA;
  if (!DATA) throw new Error('Experiment data is missing. Run generate_data.py first.');

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const COLORS = ['#55dfff', '#c8ff4d', '#ffae57', '#c58cff', '#ff6578'];
  const NAMES = DATA.providers.map(provider => provider.id);
  const TASKS = [
    ['T1', 'Coding'],
    ['T2', 'Multi-hop QA'],
    ['T3a', 'Closed-form web QA'],
    ['T3b', 'Open-ended QA'],
  ];
  const POLICY_ORDER = [
    'random', 'always_cheapest', 'always_mid', 'always_premium', 'budget_rule',
    'contextual_dsts', 'contextual_bts', 'pm_greedy', 'lincbwk', 'sw_ts', 'padct', 'oracle',
  ];
  const POLICY_NAMES = {
    random: ['Random', 'uniform allocation'],
    always_cheapest: ['Always-P-cheap', 'fixed arm'],
    always_mid: ['Always-P-mid', 'fixed arm'],
    always_premium: ['Always-P-premium', 'fixed arm'],
    budget_rule: ['BudgetRule', 'wallet thresholds'],
    contextual_dsts: ['Contextual DS-TS', 'drift, no wallet pressure'],
    contextual_bts: ['Contextual BTS', 'budgeted, no discount'],
    pm_greedy: ['PM-Greedy', 'price-aware router'],
    lincbwk: ['LinCBwK-Adapt', 'knapsack adaptation'],
    sw_ts: ['SW-TS', 'appendix baseline'],
    padct: ['PA-DCT (ours)', 'payment + drift + context'],
    oracle: ['True Oracle (UB)', 'full-information upper bound'],
  };

  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const fmtRound = value => Math.round(value).toLocaleString('en-US');
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    scenario: 'S1',
    round: 0,
    running: false,
    tempo: 1,
    timer: null,
    particles: [],
    particleId: 0,
    connectionFrame: null,
  };

  function priceFor(scenario, armIndex, round) {
    if (scenario === 'S3' && armIndex === 2 && round >= 1000) return 0.002;
    return DATA.providers[armIndex].price;
  }

  function buildDerivedScenario(scenario) {
    const trace = DATA.scenarios[scenario].trace;
    const n = DATA.meta.rounds;
    const counts = Array.from({ length: 5 }, () => new Uint16Array(n + 1));
    const quality = new Float64Array(n + 1);
    const spend = new Float64Array(n + 1);
    const failures = new Uint16Array(n + 1);
    const paReward = new Float64Array(n + 1);
    const lambda = new Float64Array(n);

    for (let round = 0; round < n; round += 1) {
      for (let arm = 0; arm < 5; arm += 1) counts[arm][round + 1] = counts[arm][round];
      const arm = Number(trace.arms[round]);
      const q = trace.qualityMilli[round] / 1000;
      const failure = Number(trace.failures[round]);
      const cost = priceFor(scenario, arm, round);
      const priorSpend = spend[round];
      let rawLambda = 1;
      if (round > 0) {
        const actualRate = (priorSpend / DATA.meta.budget) / round;
        const deviation = (actualRate - 0.0001) / 0.0001;
        rawLambda = Math.exp(clamp(DATA.meta.alpha * deviation, -50, 50));
      }
      const lambdaNorm = rawLambda / (1 + rawLambda);
      const utility = q - DATA.meta.nu * failure;
      const reward = (1 - lambdaNorm) * utility - lambdaNorm * clamp(cost / DATA.meta.cMax, 0, 1);

      counts[arm][round + 1] += 1;
      quality[round + 1] = quality[round] + q;
      spend[round + 1] = priorSpend + cost;
      failures[round + 1] = failures[round] + failure;
      paReward[round + 1] = paReward[round] + reward;
      lambda[round] = rawLambda;
    }
    return { counts, quality, spend, failures, paReward, lambda };
  }

  Object.keys(DATA.scenarios).forEach(key => {
    DATA.scenarios[key].derived = buildDerivedScenario(key);
  });

  function scenarioData() {
    return DATA.scenarios[state.scenario];
  }

  function actionAt(round = state.round) {
    if (round <= 0) return null;
    const index = clamp(Math.round(round) - 1, 0, DATA.meta.rounds - 1);
    const trace = scenarioData().trace;
    return {
      index,
      arm: Number(trace.arms[index]),
      task: Number(trace.tasks[index]),
      quality: trace.qualityMilli[index] / 1000,
      failed: trace.failures[index] === '1',
      cost: priceFor(state.scenario, Number(trace.arms[index]), index),
      lambda: scenarioData().derived.lambda[index],
    };
  }

  function allocationAt(round = state.round) {
    const points = scenarioData().allocation;
    const index = clamp(Math.round(round / 50), 0, points.length - 1);
    return points[index].s;
  }

  function posteriorAt(round = state.round) {
    const points = scenarioData().posterior;
    const target = Math.min(round, 9999);
    let low = 0;
    let high = points.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (points[middle].r <= target) low = middle;
      else high = middle - 1;
    }
    return points[low];
  }

  function phaseFor(round = state.round) {
    if (round < 180) return 0;
    if (state.scenario === 'S1') return round < 2500 ? 1 : round < 4200 ? 2 : round < 6800 ? 3 : 4;
    if (state.scenario === 'S2') return round < 3000 ? 1 : round < 3380 ? 2 : round < 6900 ? 3 : 4;
    return round < 1000 ? 1 : round < 1220 ? 2 : round < 2600 ? 3 : 4;
  }

  function eventFor(round = state.round) {
    if (state.scenario === 'S1') {
      return { code: 'MARKET · S1', title: 'Stationary market', detail: 'No shock is announced or injected.', kind: 'normal' };
    }
    if (state.scenario === 'S2') {
      if (round < 3000) return { code: 'MARKET · S2', title: 'Pre-shock market', detail: 'P-mid is currently the reliable reference arm.', kind: 'normal' };
      if (round < 5500) return { code: 'SHOCK · ROUNDS 3,000–5,500', title: 'P-mid reliability outage', detail: '30% forced failures · charged even on timeout.', kind: 'alert' };
      return { code: 'RECOVERY · ROUND 5,500', title: 'P-mid service restored', detail: 'Discounted evidence lets the buyer test its return.', kind: 'recovery' };
    }
    if (round < 1000) return { code: 'MARKET · S3', title: 'Premium still costs $0.010', detail: 'The new price is not announced to the policy.', kind: 'normal' };
    return { code: 'PRICE SHOCK · ROUND 1,000', title: 'P-premium now costs $0.002', detail: 'The receipt—not static metadata—teaches the price drop.', kind: 'opportunity' };
  }

  function playbackProfile(round = state.round) {
    if (prefersReducedMotion) return { increment: 250, delay: 40, label: 'reduced-motion batch' };
    if (round < 8) return { increment: 1, delay: 650, label: '1 round / beat' };
    if (round < 50) return { increment: 2, delay: 220, label: '2 rounds / beat' };
    if (state.scenario === 'S3' && round >= 850 && round < 1050) return { increment: 5, delay: 190, label: '5 rounds / beat' };
    if (state.scenario === 'S3' && round >= 1050 && round < 1450) return { increment: 15, delay: 100, label: '15 rounds / beat' };
    if (state.scenario === 'S2' && round >= 2820 && round < 3050) return { increment: 5, delay: 185, label: '5 rounds / beat' };
    if (state.scenario === 'S2' && round >= 3050 && round < 3550) return { increment: 16, delay: 105, label: '16 rounds / beat' };
    if (state.scenario === 'S2' && round >= 5350 && round < 5580) return { increment: 5, delay: 175, label: '5 rounds / beat' };
    if (state.scenario === 'S2' && round >= 5580 && round < 6250) return { increment: 18, delay: 95, label: '18 rounds / beat' };
    if (round < 900) return { increment: 20, delay: 90, label: '20 rounds / beat' };
    if (round < 3000) return { increment: 48, delay: 62, label: '48 rounds / beat' };
    if (round < 7000) return { increment: 90, delay: 48, label: '90 rounds / beat' };
    return { increment: 150, delay: 42, label: '150 rounds / beat' };
  }

  function nextRoundWithBoundaries(round, increment) {
    const boundaries = state.scenario === 'S2'
      ? [8, 50, 2820, 3000, 3050, 5350, 5500, 5580, 6250, 10000]
      : state.scenario === 'S3'
        ? [8, 50, 850, 1000, 1050, 1450, 10000]
        : [8, 50, 10000];
    const target = Math.min(DATA.meta.rounds, round + increment);
    const boundary = boundaries.find(value => value > round && value < target);
    return boundary ?? target;
  }

  function setPlayButton() {
    const button = $('#playPause');
    $('.play-icon', button).textContent = state.running ? 'Ⅱ' : state.round >= DATA.meta.rounds ? '↻' : '▶';
    $('b', button).textContent = state.running ? 'Pause' : state.round >= DATA.meta.rounds ? 'Replay' : 'Play';
  }

  function stopPlayback() {
    state.running = false;
    window.clearTimeout(state.timer);
    state.timer = null;
    setPlayButton();
  }

  function addPurchaseParticles(fromRound, toRound, delay) {
    if (prefersReducedMotion || window.innerWidth < 681) return;
    const span = Math.max(1, toRound - fromRound);
    const sampleCount = Math.min(span, 12);
    for (let sample = 0; sample < sampleCount; sample += 1) {
      const index = Math.min(9999, fromRound + Math.floor(((sample + 1) / sampleCount) * span) - 1);
      const trace = scenarioData().trace;
      const arm = Number(trace.arms[Math.max(0, index)]);
      state.particles.push({
        id: state.particleId += 1,
        arm,
        start: performance.now() + sample * Math.min(20, delay / Math.max(1, sampleCount)),
        duration: clamp(delay * .82, 230, 620),
        jitter: ((state.particleId * 17) % 19) - 9,
        failed: trace.failures[Math.max(0, index)] === '1',
      });
    }
    if (state.particles.length > 80) state.particles.splice(0, state.particles.length - 80);
  }

  function advance() {
    if (!state.running) return;
    const profile = playbackProfile();
    const previous = state.round;
    state.round = nextRoundWithBoundaries(state.round, Math.max(1, Math.round(profile.increment * state.tempo)));
    addPurchaseParticles(previous, state.round, profile.delay / state.tempo);
    pulsePurchase();
    updateUI();
    if (state.round >= DATA.meta.rounds) {
      stopPlayback();
      return;
    }
    state.timer = window.setTimeout(advance, profile.delay / state.tempo);
  }

  function togglePlayback() {
    if (state.running) {
      stopPlayback();
      return;
    }
    if (state.round >= DATA.meta.rounds) setRound(0, false);
    state.running = true;
    setPlayButton();
    advance();
  }

  function setRound(round, animate = false) {
    const next = clamp(Math.round(round), 0, DATA.meta.rounds);
    if (animate && next > state.round) addPurchaseParticles(state.round, next, 240);
    state.round = next;
    if (!animate) state.particles = [];
    updateUI();
  }

  function resetReplay() {
    stopPlayback();
    state.particles = [];
    setRound(0, false);
  }

  function setScenario(scenario) {
    if (!DATA.scenarios[scenario]) return;
    stopPlayback();
    state.scenario = scenario;
    state.round = 0;
    state.particles = [];
    document.body.dataset.scenario = scenario;
    $$('.scenario-tab').forEach(tab => {
      const active = tab.dataset.scenario === scenario;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    renderResultsTable();
    updateUI();
  }

  function pulsePurchase() {
    const action = actionAt();
    if (!action) return;
    const agent = $('#agentWrap');
    agent.classList.remove('buying');
    void agent.offsetWidth;
    agent.classList.add('buying');
    window.setTimeout(() => agent.classList.remove('buying'), 430);
  }

  function updateMarket() {
    const data = scenarioData();
    const derived = data.derived;
    const round = state.round;
    const action = actionAt();
    const shares = allocationAt();
    const spent = derived.spend[round];
    const remaining = DATA.meta.budget - spent;
    const phase = phaseFor();
    const event = eventFor();
    const phaseLabels = ['01 · PROBE', '02 · COMMIT', '03 · DETECT', '04 · RELEARN', '05 · SETTLE'];
    const mood = [
      ['Probing', '“What is each provider really worth?”'],
      ['Committing', '“The paid feedback is separating the arms.”'],
      ['Change detected', '“Old evidence no longer fits the receipts.”'],
      ['Relearning', '“Discount the past. Test the new market.”'],
      ['Settled', '“Spend where quality is worth its price.”'],
    ][phase];

    $('#scenarioDescription').textContent = data.description;
    $('#roundValue').textContent = fmtRound(round);
    $('#roundScrubber').value = String(round);
    $('#walletValue').textContent = `$${remaining.toFixed(2)}`;
    $('#walletFill').style.width = `${clamp(remaining / DATA.meta.budget * 100, 0, 100)}%`;
    $('#targetBurn').style.left = `${clamp((1 - round / DATA.meta.rounds) * 100, 0, 100)}%`;
    $('#budgetUsed').textContent = `${(spent / DATA.meta.budget * 100).toFixed(1)}% used`;
    $('#phaseBadge').textContent = phaseLabels[phase];
    $('#agentMood').textContent = mood[0];
    $('#agentThought').textContent = mood[1];
    $('#eventCode').textContent = event.code;
    $('#eventTitle').textContent = event.title;
    $('#eventDetail').textContent = event.detail;
    $('#eventCard').className = `event-card ${event.kind}`;
    document.body.classList.toggle('market-shock', event.kind === 'alert' || event.kind === 'opportunity');
    $('#agentWrap').classList.toggle('alert', event.kind === 'alert');

    const profile = playbackProfile();
    $('#roundSpeed').textContent = profile.label;
    $('#roundMoment').textContent = (event.kind === 'alert' || event.kind === 'opportunity' || (state.scenario === 'S2' && event.kind === 'recovery'))
      ? 'Playback slowed to reveal adaptation'
      : round < 50 ? 'Watching every purchase' : 'Compressed experiment time';

    if (action) {
      const task = TASKS[action.task];
      $('#taskBucket').textContent = task[0];
      $('#taskName').textContent = task[1];
      $('#decisionProvider').textContent = NAMES[action.arm];
      $('#receiptState').textContent = action.failed ? 'PAID · NON-DELIVERY' : 'RECEIPT · OBSERVED';
      $('#receiptQuality').textContent = action.quality.toFixed(3);
      $('#receiptCost').textContent = `$${action.cost.toFixed(4)}`;
      $('#receiptCard').className = `receipt-card ${action.failed ? 'failure' : 'success'}`;
      $('#updateRule').textContent = `${NAMES[action.arm]} × ${task[0]} updates; 19 cells only age`;
      $('#chosenUpdate').textContent = `${NAMES[action.arm]} only`;
    } else {
      $('#taskBucket').textContent = '—';
      $('#taskName').textContent = 'Waiting for task';
      $('#decisionProvider').textContent = 'Waiting…';
      $('#receiptState').textContent = 'READY';
      $('#receiptQuality').textContent = '—';
      $('#receiptCost').textContent = '—';
      $('#receiptCard').className = 'receipt-card';
      $('#updateRule').textContent = 'Only the purchased arm will update';
      $('#chosenUpdate').textContent = 'waiting';
    }

    const maxCount = Math.max(1, ...derived.counts.map(count => count[round]));
    $$('.provider-card').forEach((card, index) => {
      const count = derived.counts[index][round];
      card.classList.toggle('chosen', Boolean(action && action.arm === index));
      card.classList.toggle('failed', Boolean(action && action.arm === index && action.failed));
      $('.provider-share', card).textContent = `${Math.round(shares[index] * 100)}%`;
      $('.provider-count', card).textContent = `${fmtRound(count)} buys`;
      $('.purchase-count i', card).style.width = `${count / maxCount * 76}%`;
    });
    const promo = state.scenario === 'S3' && round >= 1000;
    $('#promoFlag').classList.toggle('show', promo);
    $('#premiumPrice').textContent = promo ? '$0.002' : '$0.010';

    $$('.phase-rail span').forEach((node, index) => node.classList.toggle('active', index === phase));
  }

  function updateMetrics() {
    const derived = scenarioData().derived;
    const round = state.round;
    const spent = derived.spend[round];
    const quality = round ? derived.quality[round] / round : 0;
    const roi = spent ? derived.quality[round] / spent : 0;
    $('#runningQuality').textContent = round ? quality.toFixed(3) : '—';
    $('#failureCount').textContent = fmtRound(derived.failures[round]);
    $('#runningRoi').textContent = round ? roi.toFixed(0) : '—';
    $('#paReward').textContent = round ? derived.paReward[round].toFixed(0) : '—';

    const phase = phaseFor();
    const learningText = [
      ['Uncertain priors', 'All five arms begin plausible.'],
      ['Beliefs separating', 'P-mid starts to dominate paid feedback.'],
      state.scenario === 'S1'
        ? ['Testing stability', 'Discounting keeps a small exploration channel open.']
        : ['Market mismatch', 'New receipts disagree with old evidence.'],
      state.scenario === 'S2'
        ? ['Reliability reallocation', 'Buying shifts away, then cautiously returns.']
        : state.scenario === 'S3'
          ? ['Cost posterior moving', 'Premium becomes valuable at the new realized price.']
          : ['Discounted tracking', 'Recent evidence carries more weight.'],
      ['Wallet-aware equilibrium', 'The dominant route is learned, not hard-coded.'],
    ][phase];
    $('#learningState').textContent = learningText[0];
    $('#learningDetail').textContent = learningText[1];
  }

  function updateBandit() {
    const action = actionAt();
    const taskIndex = action ? action.task : 0;
    const posterior = posteriorAt();
    const rawLambda = action ? action.lambda : 1;
    const lambdaNorm = rawLambda / (1 + rawLambda);
    $('#lambdaValue').textContent = rawLambda < 10 ? rawLambda.toFixed(2) : rawLambda.toFixed(1);
    $('#lambdaNorm').textContent = lambdaNorm.toFixed(2);
    $('#banditHeading').textContent = `${TASKS[taskIndex][0]} · ${TASKS[taskIndex][1]} posteriors`;

    $('#banditRows').innerHTML = DATA.providers.map((provider, arm) => {
      const mean = posterior.qm[taskIndex][arm];
      const sd = posterior.qs[taskIndex][arm];
      const costMean = posterior.cm[taskIndex][arm];
      const costSd = posterior.cs[taskIndex][arm];
      const lo = clamp((mean - 1.65 * sd + .5) / 1.5, 0, 1);
      const hi = clamp((mean + 1.65 * sd + .5) / 1.5, 0, 1);
      const marker = clamp((mean + .5) / 1.5, 0, 1);
      const score = (1 - lambdaNorm) * mean - lambdaNorm * clamp(costMean / DATA.meta.cMax, 0, 1);
      const chosen = action && action.arm === arm;
      return `
        <div class="bandit-row ${chosen ? 'chosen' : ''}">
          <div class="bandit-name"><strong>${provider.id}</strong><small>μ ${mean.toFixed(2)} · σ ${sd.toFixed(2)}</small></div>
          <div class="belief-track" title="Utility posterior mean and 90% interval"><i style="left:${(lo * 100).toFixed(1)}%;width:${((hi - lo) * 100).toFixed(1)}%"></i><b style="left:${(marker * 100).toFixed(1)}%"></b></div>
          <div class="cost-belief"><strong>$${costMean.toFixed(4)}</strong><small>C σ ${costSd.toFixed(4)}</small></div>
          <div class="score-value"><strong>${score.toFixed(2)}</strong><small>${chosen ? 'chosen pull' : 'mean score'}</small></div>
        </div>`;
    }).join('');
  }

  function canvasContext(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(10, Math.round(rect.width * dpr));
    const height = Math.max(10, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const context = canvas.getContext('2d');
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { context, width: rect.width, height: rect.height };
  }

  function drawAllocation() {
    const canvas = $('#allocationChart');
    const { context: ctx, width, height } = canvasContext(canvas);
    const points = scenarioData().allocation;
    const pad = { left: 40, right: 16, top: 20, bottom: 30 };
    const plotWidth = width - pad.left - pad.right;
    const plotHeight = height - pad.top - pad.bottom;
    ctx.clearRect(0, 0, width, height);

    ctx.font = '13px Inter';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i += 1) {
      const y = pad.top + plotHeight * i / 4;
      ctx.strokeStyle = 'rgba(217,238,226,.09)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(pad.left + plotWidth, y); ctx.stroke();
      ctx.fillStyle = 'rgba(154,172,165,.7)';
      ctx.textAlign = 'right';
      ctx.fillText(`${100 - i * 25}%`, pad.left - 7, y);
    }
    [0, 2500, 5000, 7500, 10000].forEach(round => {
      const x = pad.left + plotWidth * round / 10000;
      ctx.strokeStyle = 'rgba(217,238,226,.06)';
      ctx.beginPath(); ctx.moveTo(x, pad.top); ctx.lineTo(x, pad.top + plotHeight); ctx.stroke();
      ctx.fillStyle = 'rgba(154,172,165,.7)';
      ctx.textAlign = round === 0 ? 'left' : round === 10000 ? 'right' : 'center';
      ctx.fillText(round === 10000 ? '10k rounds' : round.toLocaleString(), x, height - 11);
    });

    if (state.scenario === 'S2') {
      const x1 = pad.left + plotWidth * .3;
      const x2 = pad.left + plotWidth * .55;
      ctx.fillStyle = 'rgba(255,101,120,.08)';
      ctx.fillRect(x1, pad.top, x2 - x1, plotHeight);
      ctx.fillStyle = 'rgba(255,101,120,.8)';
      ctx.textAlign = 'left'; ctx.fillText('MID OUTAGE', x1 + 6, pad.top + 10);
    } else if (state.scenario === 'S3') {
      const x = pad.left + plotWidth * .1;
      ctx.fillStyle = 'rgba(255,174,87,.08)';
      ctx.fillRect(x, pad.top, pad.left + plotWidth - x, plotHeight);
      ctx.fillStyle = 'rgba(255,174,87,.85)';
      ctx.textAlign = 'left'; ctx.fillText('PREMIUM → $0.002', x + 6, pad.top + 10);
    }

    const revealedIndex = clamp(Math.round(state.round / 50), 0, points.length - 1);
    for (let arm = 0; arm < 5; arm += 1) {
      const drawPath = (endIndex, alpha, lineWidth) => {
        ctx.beginPath();
        points.slice(0, endIndex + 1).forEach((point, index) => {
          const x = pad.left + plotWidth * point.r / 10000;
          const y = pad.top + plotHeight * (1 - point.s[arm]);
          if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = hexToRgba(COLORS[arm], alpha);
        ctx.lineWidth = lineWidth;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
      };
      drawPath(points.length - 1, .22, 2.4);
      if (revealedIndex > 0) drawPath(revealedIndex, .98, 4.4);
    }

    const cursorX = pad.left + plotWidth * state.round / 10000;
    ctx.strokeStyle = 'rgba(243,247,238,.92)';
    ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(cursorX, pad.top); ctx.lineTo(cursorX, pad.top + plotHeight); ctx.stroke();
    ctx.fillStyle = '#f3f7ee'; ctx.beginPath(); ctx.arc(cursorX, pad.top + plotHeight, 4, 0, Math.PI * 2); ctx.fill();
    const label = $('#chartCursorLabel');
    label.textContent = `round ${fmtRound(state.round)}`;
    label.style.left = `${clamp(cursorX, 37, width - 37)}px`;
  }

  function hexToRgba(hex, alpha) {
    const value = parseInt(hex.slice(1), 16);
    return `rgba(${value >> 16},${(value >> 8) & 255},${value & 255},${alpha})`;
  }

  function quadraticPoint(start, control, end, t) {
    const inverse = 1 - t;
    return {
      x: inverse * inverse * start.x + 2 * inverse * t * control.x + t * t * end.x,
      y: inverse * inverse * start.y + 2 * inverse * t * control.y + t * t * end.y,
    };
  }

  function connectionGeometry(arm) {
    const canvasRect = $('#connectionCanvas').getBoundingClientRect();
    const buyerRect = $('#buyerNode').getBoundingClientRect();
    const providerRect = $(`.provider-card[data-provider="${arm}"]`).getBoundingClientRect();
    const start = { x: buyerRect.right - canvasRect.left - 6, y: buyerRect.top + buyerRect.height * .46 - canvasRect.top };
    const end = { x: providerRect.left - canvasRect.left + 5, y: providerRect.top + providerRect.height / 2 - canvasRect.top };
    const control = { x: start.x + (end.x - start.x) * .53, y: start.y + (end.y - start.y) * .18 };
    return { start, control, end };
  }

  function drawConnections(now = performance.now()) {
    const canvas = $('#connectionCanvas');
    const { context: ctx, width, height } = canvasContext(canvas);
    ctx.clearRect(0, 0, width, height);
    if (window.innerWidth >= 681) {
      const shares = allocationAt();
      const progress = state.round / DATA.meta.rounds;
      for (let arm = 0; arm < 5; arm += 1) {
        const geometry = connectionGeometry(arm);
        const strandCount = Math.max(1, Math.min(9, Math.round(1 + shares[arm] * (2 + 11 * progress))));
        ctx.strokeStyle = hexToRgba(COLORS[arm], .08 + shares[arm] * .17);
        ctx.lineWidth = 2 + Math.pow(shares[arm], .7) * (6 + 25 * progress);
        ctx.beginPath();
        ctx.moveTo(geometry.start.x, geometry.start.y);
        ctx.quadraticCurveTo(geometry.control.x, geometry.control.y, geometry.end.x, geometry.end.y);
        ctx.stroke();
        for (let strand = 0; strand < strandCount; strand += 1) {
          const offset = (strand - (strandCount - 1) / 2) * 3.2;
          ctx.strokeStyle = hexToRgba(COLORS[arm], .09 + progress * .08);
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(geometry.start.x, geometry.start.y + offset * .25);
          ctx.quadraticCurveTo(geometry.control.x, geometry.control.y + offset, geometry.end.x, geometry.end.y + offset * .17);
          ctx.stroke();
        }
      }

      state.particles = state.particles.filter(particle => now < particle.start + particle.duration + 120);
      state.particles.forEach(particle => {
        if (now < particle.start) return;
        const geometry = connectionGeometry(particle.arm);
        geometry.control.y += particle.jitter;
        const t = clamp((now - particle.start) / particle.duration, 0, 1);
        const trailStart = Math.max(0, t - .2);
        ctx.beginPath();
        for (let step = 0; step <= 12; step += 1) {
          const tt = trailStart + (t - trailStart) * step / 12;
          const point = quadraticPoint(geometry.start, geometry.control, geometry.end, tt);
          if (step === 0) ctx.moveTo(point.x, point.y); else ctx.lineTo(point.x, point.y);
        }
        ctx.strokeStyle = hexToRgba(particle.failed ? '#ff6578' : COLORS[particle.arm], .9);
        ctx.lineWidth = 3.6;
        ctx.lineCap = 'round';
        ctx.stroke();
        const head = quadraticPoint(geometry.start, geometry.control, geometry.end, t);
        ctx.fillStyle = particle.failed ? '#ff6578' : '#f3f7ee';
        ctx.shadowColor = particle.failed ? '#ff6578' : COLORS[particle.arm];
        ctx.shadowBlur = 12;
        ctx.beginPath(); ctx.arc(head.x, head.y, 3.5, 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;
      });
    }
    state.connectionFrame = requestAnimationFrame(drawConnections);
  }

  function updateUI() {
    updateMarket();
    updateMetrics();
    updateBandit();
    drawAllocation();
    setPlayButton();
  }

  function renderLegend() {
    $('#allocationLegend').innerHTML = DATA.providers.map((provider, index) => `<span><i style="background:${COLORS[index]}"></i>${provider.id}</span>`).join('');
  }

  function renderScenarioCards() {
    const colors = { S1: '#5ff2bc', S2: '#ff6578', S3: '#ffae57' };
    const takeaways = {
      S1: 'Exploration costs a little PA-gap, but preserves high quality at 42% wallet use.',
      S2: 'The buyer leaves failing P-mid without collapsing into cheap-only service.',
      S3: 'The learned cost posterior captures the promotion in about 200 rounds.',
    };
    $('#scenarioResults').innerHTML = Object.entries(DATA.scenarios).map(([scenario, data]) => {
      const metric = data.metrics.padct;
      return `
        <article class="result-card" data-result-scenario="${scenario}" tabindex="0" style="--scenario-color:${colors[scenario]}">
          <header><div><span>${scenario} · ${data.short.toUpperCase()}</span><h3>${data.name}</h3></div><small>PA-DCT</small></header>
          <p>${takeaways[scenario]}</p>
          <div class="result-metrics">
            <div><span>QUALITY ↑</span><strong>${metric.q_bar_T_mean.toFixed(3)}</strong></div>
            <div><span>BUDGET USE</span><strong>${metric.budget_pct_mean.toFixed(0)}%</strong></div>
            <div><span>ROI ↑</span><strong>${metric.roi_mean.toFixed(0)}</strong></div>
            <div><span>PA-GAP/T ↓</span><strong>${metric.pa_gap_per_T_mean.toFixed(3)}</strong></div>
          </div>
          <div class="adapt-readout"><span>Shock-response time</span><strong>${data.adaptT == null ? 'n/a · no shock' : `${fmtRound(data.adaptT)} rounds`}</strong></div>
        </article>`;
    }).join('');

    $$('.result-card').forEach(card => {
      const activate = () => {
        setScenario(card.dataset.resultScenario);
        $('#replay').scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
      };
      card.addEventListener('click', activate);
      card.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); }
      });
    });
  }

  function renderResultsTable() {
    const metrics = scenarioData().metrics;
    const available = POLICY_ORDER.filter(policy => metrics[policy]);
    const nonOracle = available.filter(policy => policy !== 'oracle');
    const bestQuality = Math.max(...nonOracle.map(policy => metrics[policy].q_bar_T_mean));
    const bestRoi = Math.max(...nonOracle.map(policy => metrics[policy].roi_mean));
    const bestGap = Math.min(...nonOracle.map(policy => metrics[policy].pa_gap_per_T_mean));
    $('#tableTitle').textContent = `${state.scenario} · ${scenarioData().name} endpoint`;
    $('#resultsBody').innerHTML = available.map(policy => {
      const row = metrics[policy];
      const label = POLICY_NAMES[policy];
      const isOurs = policy === 'padct';
      return `
        <tr class="${isOurs ? 'highlight' : ''}">
          <td>${label[0]}<br><span class="policy-note">${label[1]}</span></td>
          <td class="${Math.abs(row.q_bar_T_mean - bestQuality) < 1e-9 ? 'metric-best' : ''}">${row.q_bar_T_mean.toFixed(3)}</td>
          <td>${row.budget_pct_mean.toFixed(0)}%</td>
          <td class="${Math.abs(row.roi_mean - bestRoi) < 1e-9 ? 'metric-best' : ''}">${row.roi_mean.toFixed(0)}</td>
          <td class="${Math.abs(row.pa_gap_per_T_mean - bestGap) < 1e-9 ? 'metric-best' : ''}">${row.pa_gap_per_T_mean.toFixed(3)}</td>
          <td class="policy-note">${policy === 'oracle' ? 'upper bound' : isOurs ? 'balanced adaptive trade-off' : policy.includes('always') ? 'regime-bound' : 'comparator'}</td>
        </tr>`;
    }).join('');
  }

  function jumpNearEvent() {
    const target = state.scenario === 'S2' ? 2860 : state.scenario === 'S3' ? 880 : 2500;
    setRound(target, false);
  }

  function beginFromHero() {
    $('#replay').scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    window.setTimeout(() => {
      if (!state.running) togglePlayback();
    }, prefersReducedMotion ? 0 : 650);
  }

  $('#playPause').addEventListener('click', togglePlayback);
  $('#resetReplay').addEventListener('click', resetReplay);
  $('#jumpEvent').addEventListener('click', jumpNearEvent);
  $('#enterReplay').addEventListener('click', beginFromHero);
  $('#replayTop').addEventListener('click', () => {
    resetReplay();
    beginFromHero();
  });
  $('#roundScrubber').addEventListener('input', event => {
    stopPlayback();
    setRound(Number(event.target.value), false);
  });
  $('#tempo').addEventListener('input', event => {
    state.tempo = Number(event.target.value);
    $('#tempoValue').textContent = `${state.tempo.toFixed(1)}×`;
  });
  $$('.scenario-tab').forEach(tab => tab.addEventListener('click', () => setScenario(tab.dataset.scenario)));
  window.addEventListener('resize', () => {
    drawAllocation();
    state.particles = [];
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.running) stopPlayback();
  });

  renderLegend();
  renderScenarioCards();
  renderResultsTable();
  updateUI();
  drawConnections();
})();
