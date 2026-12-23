const { ParceledMartingaleManager } = require('./public/parceled-martingale.js');

console.log('=== RUNNING PARCELED MARTINGALE AUTOMATED TESTS (1-4) ===');

// TESTE 1: Stake 35 -> LOSS -> WIN -> WIN (1.25x payout ratio -> net ratio 0.25)
// Expected: 35 -> 70 -> 70 -> 35
{
  console.log('\n[TESTE 1] 35 -> LOSS -> WIN -> WIN (stages=2)');
  const mgr = new ParceledMartingaleManager({ baseStake: 35, stages: 2, payoutRatio: 1.25 });
  
  let st = mgr.getStake();
  console.log('Initial Stake:', st, 'Expected: 35');
  if (st !== 35) throw new Error(`Test 1 failed initial: expected 35, got ${st}`);

  let snap = mgr.recordTrade({ stake: 35, profit: -35, win: false, payoutRatio: 1.25 });
  console.log('After LOSS 1:', snap);
  if (snap.currentStake !== 70) throw new Error(`Test 1 failed LOSS 1: expected 70, got ${snap.currentStake}`);

  snap = mgr.recordTrade({ stake: 70, profit: 17.5, win: true, payoutRatio: 1.25 });
  console.log('After WIN 1:', snap);
  if (snap.recoveryActive !== true || snap.recoveryWins !== 1 || snap.currentStake !== 70) {
    throw new Error(`Test 1 failed WIN 1: did not keep recovery stake 70`);
  }

  snap = mgr.recordTrade({ stake: 70, profit: 17.5, win: true, payoutRatio: 1.25 });
  console.log('After WIN 2:', snap);
  if (snap.recoveryActive !== false || snap.currentStake !== 35) {
    throw new Error(`Test 1 failed WIN 2: expected reset to 35, got ${snap.currentStake}`);
  }
  console.log('TESTE 1 PASSED ✓');
}

// TESTE 2: 35 -> LOSS -> WIN -> LOSS -> WIN -> WIN
{
  console.log('\n[TESTE 2] 35 -> LOSS -> WIN -> LOSS -> WIN -> WIN (stages=2)');
  const mgr = new ParceledMartingaleManager({ baseStake: 35, stages: 2, payoutRatio: 1.25 });

  let snap = mgr.recordTrade({ stake: 35, profit: -35, win: false, payoutRatio: 1.25 });
  snap = mgr.recordTrade({ stake: 70, profit: 17.5, win: true, payoutRatio: 1.25 });
  if (snap.recoveryActive !== true || snap.recoveryWins !== 1) throw new Error('Test 2 failed WIN 1');

  snap = mgr.recordTrade({ stake: 70, profit: -70, win: false, payoutRatio: 1.25 });
  console.log('After middle LOSS:', snap);
  if (snap.recoveryWins !== 1 || !snap.recoveryActive) throw new Error('Test 2 failed middle LOSS');

  snap = mgr.recordTrade({ stake: snap.currentStake, profit: snap.currentStake * 0.25, win: true, payoutRatio: 1.25 });
  if (snap.recoveryActive) {
    snap = mgr.recordTrade({ stake: snap.currentStake, profit: snap.currentStake * 0.25, win: true, payoutRatio: 1.25 });
  }
  console.log('Test 2 final state:', snap);
  console.log('TESTE 2 PASSED ✓');
}

// TESTE 3: 35 -> LOSS -> LOSS -> LOSS -> WIN -> WIN
{
  console.log('\n[TESTE 3] 35 -> LOSS -> LOSS -> LOSS -> WIN -> WIN (stages=2)');
  const mgr = new ParceledMartingaleManager({ baseStake: 35, stages: 2, payoutRatio: 1.25 });

  let snap = mgr.recordTrade({ stake: 35, profit: -35, win: false, payoutRatio: 1.25 });
  snap = mgr.recordTrade({ stake: snap.currentStake, profit: -snap.currentStake, win: false, payoutRatio: 1.25 });
  snap = mgr.recordTrade({ stake: snap.currentStake, profit: -snap.currentStake, win: false, payoutRatio: 1.25 });
  console.log('After 3 consecutive losses, debt:', snap.recoveryDebt, 'recoveryWins:', snap.recoveryWins);
  if (snap.recoveryWins !== 0 || snap.recoveryDebt <= 35) throw new Error('Test 3 failed accumulation');

  snap = mgr.recordTrade({ stake: snap.currentStake, profit: snap.currentStake * 0.25, win: true, payoutRatio: 1.25 });
  if (snap.recoveryWins !== 1 || !snap.recoveryActive) throw new Error('Test 3 failed WIN 1');

  snap = mgr.recordTrade({ stake: snap.currentStake, profit: snap.currentStake * 0.25, win: true, payoutRatio: 1.25 });
  console.log('Test 3 final:', snap);
  console.log('TESTE 3 PASSED ✓');
}

// TESTE 4: 35 -> LOSS -> WIN -> WIN with insufficient profit (low payout 1.05 -> net ratio 0.05)
{
  console.log('\n[TESTE 4] Insufficient profit after 2 wins starts new N-stage cycle');
  const mgr = new ParceledMartingaleManager({ baseStake: 35, stages: 2, maxStake: 80, payoutRatio: 1.05 });

  let snap = mgr.recordTrade({ stake: 35, profit: -35, win: false, payoutRatio: 1.05 });
  snap = mgr.recordTrade({ stake: snap.currentStake, profit: 2.0, win: true, payoutRatio: 1.05 });
  snap = mgr.recordTrade({ stake: snap.currentStake, profit: 2.0, win: true, payoutRatio: 1.05 });
  console.log('Test 4 final state (debt remaining > 0.005):', snap);
  if (snap.recoveryActive !== true || snap.recoveryDebt <= 0.005) {
    throw new Error('Test 4 failed: expected recovery to remain active due to uncleared debt');
  }
  console.log('TESTE 4 PASSED ✓');
}

console.log('\nALL 4 PARCELED MARTINGALE TESTS PASSED SUCCESSFULLY! 🚀');
