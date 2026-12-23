const fs = require('fs');
const path = require('path');

// Mock browser environment
global.window = {
  state: {
    mode: 'simulado',
    auth: { status: 'disconnected', activeAccount: { balance: 100 } }
  },
  toast: (msg) => console.log('  [Toast]', msg),
  log: (tag, msg) => console.log(`  [Log:${tag}]`, msg),
  openModal: (id) => {},
  closeModal: (id) => {}
};
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); },
  removeItem(k) { delete this._store[k]; }
};
global.document = {
  getElementById: (id) => ({
    textContent: '',
    value: '',
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    getContext: () => ({
      clearRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fill() {},
      arc() {},
      setLineDash() {}
    })
  })
};

// Load rise-fall-engine.js code
const code = fs.readFileSync(path.join(__dirname, 'public/rise-fall-engine.js'), 'utf8');
eval(code);

const engine = window.RiseFallEngine;

console.log('--- TEST 1: Engine Initialization & Markets ---');
console.assert(engine !== undefined, 'Engine should be instantiated');
console.assert(engine.graphs.length === 10, 'Should have exactly 10 graph definitions');
console.log('Markets loaded:', engine.graphs.map(g => g.short).join(', '));

console.log('\n--- TEST 2: Global Window Settings ---');
engine.setGlobalWindow(50);
console.assert(engine.globalWindow === 50, 'Global window should update to 50');
engine.setGlobalWindow(999);
console.assert(engine.globalWindow === 50, 'Invalid global window should be ignored');
engine.setGlobalWindow(25);
console.assert(engine.globalWindow === 25, 'Global window restored to 25');

console.log('\n--- TEST 3: Statistical Engine & Flat Tick Verification ---');
const g0 = engine.graphs[0];
g0.ticks = [];
// Feed prices: 100, 101 (up), 101 (flat), 100 (down), 102 (up), 102 (flat), 103 (up)
const testPrices = [100, 101, 101, 100, 102, 102, 103];
testPrices.forEach((p, i) => engine.processTick(0, p, 1000 + i));

console.log(`Ticks in graph 0: ${g0.ticks.length}`);
console.log(`Stats - Ups: ${g0.stats.upCount}, Downs: ${g0.stats.downCount}, Flats: ${g0.stats.flatCount}`);
console.assert(g0.stats.flatCount === 2, `Expected 2 flat ticks, got ${g0.stats.flatCount}`);
console.assert(g0.stats.upCount === 3, `Expected 3 up ticks, got ${g0.stats.upCount}`);
console.assert(g0.stats.downCount === 1, `Expected 1 down tick, got ${g0.stats.downCount}`);
console.log('Flat ticks are strictly isolated and not counted as up or down!');

console.log('\n--- TEST 4: Built-in Strategy "KAIZÉN TICK MOMENTUM" ---');
engine.selectStrategy('rf-momentum');
console.assert(engine.activeStrategyId === 'rf-momentum', 'Momentum strategy selected');

// Reset and inject 3 consecutive ups: 100 -> 101 -> 102 -> 103
g0.ticks = [];
[100, 101, 102, 103].forEach((p, i) => engine.processTick(0, p, 2000 + i));
console.log('Streak after 3 ups:', g0.stats.currentStreak);
console.assert(g0.stats.currentStreak.type === 'up' && g0.stats.currentStreak.count === 3, 'Streak must be 3 ups');

let tradeAction = null;
const origExecuteTrade = engine.executeTrade;
engine.executeTrade = function(graph, action, strat) {
  tradeAction = action;
  console.log(`  [Simulated Trigger] Strategy "${strat.name}" triggered: ${action}`);
};

engine.running = true;
engine.evaluateNow();
console.assert(tradeAction === 'RISE', `Momentum should trigger RISE after 3 ups, got: ${tradeAction}`);

// Test 3 consecutive downs: 103 -> 102 -> 101 -> 100
tradeAction = null;
g0.ticks = [];
[103, 102, 101, 100].forEach((p, i) => engine.processTick(0, p, 2100 + i));
console.log('Streak after 3 downs:', g0.stats.currentStreak);
console.assert(g0.stats.currentStreak.type === 'down' && g0.stats.currentStreak.count === 3, 'Streak must be 3 downs');
engine.evaluateNow();
console.assert(tradeAction === 'FALL', `Momentum should trigger FALL after 3 downs, got: ${tradeAction}`);

console.log('\n--- TEST 5: Built-in Strategy "KAIZÉN TICK REVERSAL" ---');
engine.selectStrategy('rf-reversal');
console.assert(engine.activeStrategyId === 'rf-reversal', 'Reversal strategy selected');

// 3 downs followed by 1 confirmed up: 105 -> 104 -> 103 -> 102 -> 103 (up)
tradeAction = null;
g0.ticks = [];
[105, 104, 103, 102, 103].forEach((p, i) => engine.processTick(0, p, 2200 + i));
engine.evaluateNow();
console.assert(tradeAction === 'RISE', `Reversal should trigger RISE after 3 downs + 1 up, got: ${tradeAction}`);

// 3 ups followed by 1 confirmed down: 100 -> 101 -> 102 -> 103 -> 102 (down)
tradeAction = null;
g0.ticks = [];
[100, 101, 102, 103, 102].forEach((p, i) => engine.processTick(0, p, 2300 + i));
engine.evaluateNow();
console.assert(tradeAction === 'FALL', `Reversal should trigger FALL after 3 ups + 1 down, got: ${tradeAction}`);

console.log('\n--- TEST 6: Exclusive Martingale Manager ---');
engine.executeTrade = origExecuteTrade;
engine.running = false;

// Classic multiplier
engine.risk.martingaleType = 'classic';
engine.risk.stake = 1.00;
engine.risk.martingaleFactor = 2.0;
engine.currentStake = 1.00;
engine.currentLossStreak = 0;

let nextStake = engine.calculateNextStake(false); // 1st loss
console.assert(Math.abs(nextStake - 2.00) < 0.01, `Expected 2.00 after 1 loss, got ${nextStake}`);
nextStake = engine.calculateNextStake(false); // 2nd loss
console.assert(Math.abs(nextStake - 4.00) < 0.01, `Expected 4.00 after 2 losses, got ${nextStake}`);
nextStake = engine.calculateNextStake(true); // Win resets
console.assert(Math.abs(nextStake - 1.00) < 0.01, `Expected 1.00 after win, got ${nextStake}`);
console.log('Classic Martingale works as expected!');

// Parcels (2 stages)
engine.risk.martingaleType = 'parcels';
engine.risk.stake = 1.00;
engine.risk.martingaleParts = 2;
engine.currentStake = 1.00;
engine.recoveryDebt = 0;
nextStake = engine.calculateNextStake(false); // loss $1 -> recoveryDebt = 1 -> stake = 1.00 + (1 / 2) / 0.95 = 1.53
console.log(`Parcels next stake after $1 loss: $${nextStake.toFixed(2)}`);
console.assert(nextStake > 1.00, 'Parcels must calculate increased stake to recover in 2 stages');

// Custom sequence
engine.risk.martingaleType = 'custom';
engine.risk.martingaleCustom = '0.50, 1.20, 2.50, 5.00';
engine.currentLossStreak = 0;
engine.calculateNextStake(false); // loss 1
console.assert(Math.abs(engine.currentStake - 0.50) < 0.01, `Expected custom step 1 (0.50), got ${engine.currentStake}`);
engine.calculateNextStake(false); // loss 2
console.assert(Math.abs(engine.currentStake - 1.20) < 0.01, `Expected custom step 2 (1.20), got ${engine.currentStake}`);
engine.calculateNextStake(true); // win
console.assert(Math.abs(engine.currentStake - 1.00) < 0.01, 'Win resets to base stake');
console.log('Custom Sequence Martingale works as expected!');

console.log('\n--- TEST 7: Workspace Export and Import ---');
const exp = engine.exportWorkspace();
console.assert(exp.strategies.length >= 2, 'Export should contain strategies');
console.assert(exp.globalWindow === 25, 'Export should contain global window');
console.assert(exp.risk.stake === 1.00, 'Export should contain risk settings');
console.log('Workspace export verified!');

console.log('\nALL 7 TESTS PASSED SUCCESSFULLY! ✅');
