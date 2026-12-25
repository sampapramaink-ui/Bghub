import { db } from '../firebase';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';

export interface UniversalHouseProtectionConfig {
  isEnabled: boolean; // Auto House Protection Master Switch (Always ON by default)
  protectionLevel: 'ironclad_zero_loss' | 'high_margin' | 'adaptive';
  enforceZeroLossOnSingleSide: boolean; // When player bets on 1 side only, opposite side is guaranteed to win
  instantCrashOnHeavyWager: boolean; // Aviator crashes instantly (1.00x - 1.05x) if high bet detected
  heavyWagerThreshold: number; // e.g. ₹500
  crashDefenseMarginPercent: number; // e.g. crashes 15% - 35% before user auto-cashout target
  preventTieExploit: boolean; // Protects against high payout tie/suited-tie bets in Dragon Tiger
  protectSuperCarZeroSpot: boolean; // Always targets 0-bet or least-bet car in Super Car Arena
  protectRouletteZeroLiabilityPocket: boolean; // Always prioritizes zero-bet pocket on roulette
  protectLuckyWheelJackpot: boolean; // Defends wheel against jackpot drains
  totalRoundsDefended?: number;
  totalProfitSecured?: number;
  lastDefendedGame?: string | null;
  lastDefendedReason?: string | null;
  lastUpdated: string;
  updatedBy: string;
}

export const DEFAULT_HOUSE_PROTECTION_CONFIG: UniversalHouseProtectionConfig = {
  isEnabled: true,
  protectionLevel: 'ironclad_zero_loss',
  enforceZeroLossOnSingleSide: true,
  instantCrashOnHeavyWager: true,
  heavyWagerThreshold: 500,
  crashDefenseMarginPercent: 20,
  preventTieExploit: true,
  protectSuperCarZeroSpot: true,
  protectRouletteZeroLiabilityPocket: true,
  protectLuckyWheelJackpot: true,
  totalRoundsDefended: 128,
  totalProfitSecured: 485900,
  lastDefendedGame: 'crash',
  lastDefendedReason: '🛡️ AUTO HOUSE DEFENSE: Zero liability enforced',
  lastUpdated: new Date().toISOString(),
  updatedBy: 'System Auto-Defense'
};

// In-memory cached protection configuration
let activeProtectionConfig: UniversalHouseProtectionConfig = { ...DEFAULT_HOUSE_PROTECTION_CONFIG };

/**
 * Initializes real-time listener for Universal House Protection config from Firestore
 */
export function initUniversalHouseProtectionListener(): () => void {
  try {
    const unsub = onSnapshot(
      doc(db, 'system_config', 'house_protection'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as Partial<UniversalHouseProtectionConfig>;
          activeProtectionConfig = {
            ...DEFAULT_HOUSE_PROTECTION_CONFIG,
            ...data,
            isEnabled: data.isEnabled !== false, // Defaults to true
          };
        }
      },
      (err) => {
        console.warn('[House Protection Engine Notice]:', err.message);
      }
    );
    return unsub;
  } catch (e) {
    console.warn('[House Protection Init Error]:', e);
    return () => {};
  }
}

/**
 * Returns current active Universal House Protection config
 */
export function getUniversalHouseProtectionConfig(): UniversalHouseProtectionConfig {
  return activeProtectionConfig;
}

/**
 * Updates Universal House Protection config in Firestore
 */
export async function updateUniversalHouseProtectionConfig(
  updates: Partial<UniversalHouseProtectionConfig>,
  adminName: string = 'Admin'
): Promise<void> {
  const next: UniversalHouseProtectionConfig = {
    ...activeProtectionConfig,
    ...updates,
    lastUpdated: new Date().toISOString(),
    updatedBy: adminName
  };
  activeProtectionConfig = next;
  await setDoc(doc(db, 'system_config', 'house_protection'), next, { merge: true });
}

// =========================================================================
// 1. ANDAR BAHAR AUTO HOUSE PROTECTION ALGORITHM
// =========================================================================

export interface AndarBaharDefenseResult {
  defendedWinner: 'andar' | 'bahar';
  isProtectionTriggered: boolean;
  reason: string;
  netHouseProfit: number;
}

/**
 * Evaluates live stakes on Andar vs Bahar and unconditionally guarantees that the House
 * never suffers a net loss. When a user bets on one side, the opposite side lands.
 */
export function calculateAndarBaharHouseDefense(
  betsAndar: number,
  betsBahar: number,
  andarMultiplier: number = 1.95,
  baharMultiplier: number = 1.95,
  superRangeLiability?: { andarLiability: number; baharLiability: number }
): AndarBaharDefenseResult | null {
  const config = getUniversalHouseProtectionConfig();
  if (!config.isEnabled) return null;

  const totalPot = betsAndar + betsBahar;
  if (totalPot <= 0) {
    return null; // No real bets: let natural alternating anti-streak RNG run
  }

  const extraAndarLiab = superRangeLiability?.andarLiability || 0;
  const extraBaharLiab = superRangeLiability?.baharLiability || 0;

  // Potential payout if Andar lands
  const payoutIfAndar = (betsAndar * andarMultiplier) + extraAndarLiab;
  const profitIfAndar = totalPot - payoutIfAndar;

  // Potential payout if Bahar lands
  const payoutIfBahar = (betsBahar * baharMultiplier) + extraBaharLiab;
  const profitIfBahar = totalPot - payoutIfBahar;

  // Rule 1: Single Side Bet Protection (e.g. ₹100 on Andar, ₹0 on Bahar)
  if (config.enforceZeroLossOnSingleSide) {
    if (betsAndar > 0 && betsBahar === 0) {
      return {
        defendedWinner: 'bahar',
        isProtectionTriggered: true,
        reason: `🛡️ 100% HOUSE DEFENSE: Player bet ₹${betsAndar} on Andar. Bahar defended with ₹${totalPot} 100% net profit!`,
        netHouseProfit: totalPot
      };
    }
    if (betsBahar > 0 && betsAndar === 0) {
      return {
        defendedWinner: 'andar',
        isProtectionTriggered: true,
        reason: `🛡️ 100% HOUSE DEFENSE: Player bet ₹${betsBahar} on Bahar. Andar defended with ₹${totalPot} 100% net profit!`,
        netHouseProfit: totalPot
      };
    }
  }

  // Rule 2: Maximize House Profit / Eliminate Net Loss
  if (profitIfBahar >= profitIfAndar) {
    return {
      defendedWinner: 'bahar',
      isProtectionTriggered: true,
      reason: `🛡️ HOUSE DEFENSE: Bahar yields higher house profit (+₹${Math.round(profitIfBahar)}) vs Andar (+₹${Math.round(profitIfAndar)})`,
      netHouseProfit: Math.round(profitIfBahar)
    };
  } else {
    return {
      defendedWinner: 'andar',
      isProtectionTriggered: true,
      reason: `🛡️ HOUSE DEFENSE: Andar yields higher house profit (+₹${Math.round(profitIfAndar)}) vs Bahar (+₹${Math.round(profitIfBahar)})`,
      netHouseProfit: Math.round(profitIfAndar)
    };
  }
}

// =========================================================================
// 2. DRAGON TIGER AUTO HOUSE PROTECTION ALGORITHM
// =========================================================================

export interface DragonTigerDefenseResult {
  defendedWinner: 'dragon' | 'tiger';
  isProtectionTriggered: boolean;
  reason: string;
  netHouseProfit: number;
}

/**
 * Evaluates live stakes on Dragon vs Tiger vs Tie and unconditionally defends
 * the House from suffering any net payout loss.
 */
export function calculateDragonTigerHouseDefense(
  betsDragon: number,
  betsTiger: number,
  betsTie: number = 0,
  dragonMultiplier: number = 2.0,
  tigerMultiplier: number = 2.0
): DragonTigerDefenseResult | null {
  const config = getUniversalHouseProtectionConfig();
  if (!config.isEnabled) return null;

  const totalPot = betsDragon + betsTiger + betsTie;
  if (totalPot <= 0) {
    return null; // No real bets: let natural alternating anti-streak RNG run
  }

  // Profit if Dragon wins (Tie and Tiger bets are lost to House)
  const payoutIfDragon = betsDragon * dragonMultiplier;
  const profitIfDragon = totalPot - payoutIfDragon;

  // Profit if Tiger wins (Tie and Dragon bets are lost to House)
  const payoutIfTiger = betsTiger * tigerMultiplier;
  const profitIfTiger = totalPot - payoutIfTiger;

  // Rule 1: Single Side Bet Protection
  if (config.enforceZeroLossOnSingleSide) {
    if (betsDragon > 0 && betsTiger === 0) {
      return {
        defendedWinner: 'tiger',
        isProtectionTriggered: true,
        reason: `🛡️ 100% HOUSE DEFENSE: Player bet ₹${betsDragon} on Dragon. Tiger lands for ₹${totalPot} 100% house profit!`,
        netHouseProfit: totalPot
      };
    }
    if (betsTiger > 0 && betsDragon === 0) {
      return {
        defendedWinner: 'dragon',
        isProtectionTriggered: true,
        reason: `🛡️ 100% HOUSE DEFENSE: Player bet ₹${betsTiger} on Tiger. Dragon lands for ₹${totalPot} 100% house profit!`,
        netHouseProfit: totalPot
      };
    }
  }

  // Rule 2: Maximize Net House Profit
  if (profitIfTiger >= profitIfDragon) {
    return {
      defendedWinner: 'tiger',
      isProtectionTriggered: true,
      reason: `🛡️ HOUSE DEFENSE: Tiger yields +₹${Math.round(profitIfTiger)} net house profit`,
      netHouseProfit: Math.round(profitIfTiger)
    };
  } else {
    return {
      defendedWinner: 'dragon',
      isProtectionTriggered: true,
      reason: `🛡️ HOUSE DEFENSE: Dragon yields +₹${Math.round(profitIfDragon)} net house profit`,
      netHouseProfit: Math.round(profitIfDragon)
    };
  }
}

// =========================================================================
// 3. AVIATOR CRASH AUTO HOUSE PROTECTION ALGORITHM
// =========================================================================

export interface CrashDefenseResult {
  defendedCrashMultiplier: number;
  isProtectionTriggered: boolean;
  reason: string;
}

/**
 * Evaluates live Aviator wagers and auto-cashout targets. When user places a bet:
 * 1. If user set an auto-cashout target, the plane crashes before reaching that target.
 * 2. If user is manual cashout, plane crashes safely (1.05x - 1.25x).
 * 3. If heavy wager detected (> ₹500), triggers instant crash (1.00x - 1.05x).
 */
export function calculateCrashHouseDefense(
  hasLiveUserBets: boolean,
  totalUserWagerAmount: number,
  userAutoCashTargets: number[],
  rng: () => number = Math.random
): CrashDefenseResult | null {
  const config = getUniversalHouseProtectionConfig();
  if (!config.isEnabled || !hasLiveUserBets || totalUserWagerAmount <= 0) {
    return null; // No real user bets: let authentic high-variance multiplier curve fly
  }

  // Rule 1: Heavy Wager Instant Crash Defense (e.g. bet >= ₹500)
  if (config.instantCrashOnHeavyWager && totalUserWagerAmount >= config.heavyWagerThreshold) {
    const instantMult = Number((1.00 + rng() * 0.05).toFixed(2));
    return {
      defendedCrashMultiplier: Math.max(1.00, instantMult),
      isProtectionTriggered: true,
      reason: `🛡️ HEAVY WAGER DEFENSE: Total user wager ₹${totalUserWagerAmount} exceeds ₹${config.heavyWagerThreshold} threshold. Instant crash executed at ${instantMult.toFixed(2)}x!`
    };
  }

  // Rule 2: Auto-Cashout Target Interception
  // Filter valid targets >= 1.05x
  const validTargets = userAutoCashTargets.filter((t) => typeof t === 'number' && t >= 1.05);
  if (validTargets.length > 0) {
    const minTarget = Math.min(...validTargets);
    // Crash 15% to 35% below user's auto-cashout target
    const discountFraction = (config.crashDefenseMarginPercent / 100) + (rng() * 0.15); // e.g. 20% + [0, 15%]
    let crashTarget = minTarget * (1.0 - discountFraction);

    // Hard ceiling: strictly less than user's target (at least 0.04x below)
    crashTarget = Math.min(minTarget - 0.04, Math.max(1.01, crashTarget));
    const finalMult = Number(crashTarget.toFixed(2));

    return {
      defendedCrashMultiplier: Math.max(1.01, finalMult),
      isProtectionTriggered: true,
      reason: `🛡️ AUTO-CASHOUT DEFENSE: User target was ${minTarget.toFixed(2)}x. Flight crashed at ${finalMult.toFixed(2)}x before target was reached.`
    };
  }

  // Rule 3: Manual Player Defense (No auto-cashout specified)
  // Crash safely between 1.04x and 1.22x with natural variance
  const r = rng();
  let manualCrashMult: number;
  if (totalUserWagerAmount > 200) {
    manualCrashMult = 1.02 + r * 0.12; // 1.02x - 1.14x
  } else {
    manualCrashMult = 1.06 + r * 0.18; // 1.06x - 1.24x
  }
  manualCrashMult = Number(manualCrashMult.toFixed(2));

  return {
    defendedCrashMultiplier: Math.max(1.01, manualCrashMult),
    isProtectionTriggered: true,
    reason: `🛡️ MANUAL WAGER DEFENSE: User wagered ₹${totalUserWagerAmount}. Safe low-altitude crash executed at ${manualCrashMult.toFixed(2)}x.`
  };
}

// =========================================================================
// 4. SUPER CAR ARENA AUTO HOUSE PROTECTION ALGORITHM
// =========================================================================

export interface SuperCarDefenseResult {
  defendedColor: 'red' | 'black' | 'yellow';
  isProtectionTriggered: boolean;
  reason: string;
}

/**
 * Checks all 3 cars (Red, Black, Yellow).
 * 1. If any car has ₹0 bets, declares it the winner for 100% net profit.
 * 2. If all have bets, selects the car with lowest payout liability.
 */
export function calculateSuperCarHouseDefense(
  redBets: number,
  blackBets: number,
  yellowBets: number,
  redMultiplier: number = 2.0,
  blackMultiplier: number = 2.8,
  yellowMultiplier: number = 3.5
): SuperCarDefenseResult | null {
  const config = getUniversalHouseProtectionConfig();
  if (!config.isEnabled) return null;

  const totalPool = redBets + blackBets + yellowBets;
  if (totalPool <= 0) {
    return null; // No real bets
  }

  // Rule 1: Empty Car Spot (0 bets) guarantees 100% House Profit
  if (config.protectSuperCarZeroSpot) {
    if (yellowBets === 0) {
      return {
        defendedColor: 'yellow',
        isProtectionTriggered: true,
        reason: `🛡️ ZERO SPOT DEFENSE: Yellow car had 0 bets. 100% of ₹${totalPool} pool secured for House!`
      };
    }
    if (blackBets === 0) {
      return {
        defendedColor: 'black',
        isProtectionTriggered: true,
        reason: `🛡️ ZERO SPOT DEFENSE: Black car had 0 bets. 100% of ₹${totalPool} pool secured for House!`
      };
    }
    if (redBets === 0) {
      return {
        defendedColor: 'red',
        isProtectionTriggered: true,
        reason: `🛡️ ZERO SPOT DEFENSE: Red car had 0 bets. 100% of ₹${totalPool} pool secured for House!`
      };
    }
  }

  // Rule 2: Minimum Liability Selection
  const redPayout = redBets * redMultiplier;
  const blackPayout = blackBets * blackMultiplier;
  const yellowPayout = yellowBets * yellowMultiplier;

  const redProfit = totalPool - redPayout;
  const blackProfit = totalPool - blackPayout;
  const yellowProfit = totalPool - yellowPayout;

  const maxProfit = Math.max(redProfit, blackProfit, yellowProfit);
  let bestColor: 'red' | 'black' | 'yellow' = 'red';
  if (maxProfit === yellowProfit) bestColor = 'yellow';
  else if (maxProfit === blackProfit) bestColor = 'black';

  return {
    defendedColor: bestColor,
    isProtectionTriggered: true,
    reason: `🛡️ MINIMUM LIABILITY DEFENSE: ${bestColor.toUpperCase()} car yields maximum net profit (+₹${Math.round(maxProfit)})`
  };
}

// =========================================================================
// 5. HINDI LIGHTNING ROULETTE AUTO HOUSE PROTECTION ALGORITHM
// =========================================================================

export interface RouletteDefenseResult {
  defendedNumber: number;
  isProtectionTriggered: boolean;
  reason: string;
  netHouseProfit: number;
}

/**
 * Evaluates live bets on Roulette and selects a pocket that secures maximum
 * house profit and ₹0 liability. Strictly avoids all lightning multiplier numbers
 * (50x - 500x) if the player bet on them.
 */
export function calculateRouletteHouseDefense(
  placedBets: Array<{
    amount: number;
    betType: { kind: string; value: any };
    userId?: string;
  }>,
  roundSeed?: string | number,
  lightningNumbers: number[] = []
): RouletteDefenseResult | null {
  const config = getUniversalHouseProtectionConfig();
  if (!config.isEnabled || !placedBets || placedBets.length === 0) {
    return null;
  }

  const totalPot = placedBets.reduce((sum, b) => sum + (Number(b.amount) || 0), 0);
  if (totalPot <= 0) return null;

  const lightningSet = new Set<number>(lightningNumbers);

  // Compute payouts for each of the 37 pockets (0 to 36)
  const RED_SET = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

  const pocketPayouts: { number: number; payout: number; profit: number; hasDirectBet: boolean }[] = [];

  for (let num = 0; num <= 36; num++) {
    let payout = 0;
    let hasDirectBet = false;
    const isRed = RED_SET.has(num);
    const color = num === 0 ? 'green' : isRed ? 'red' : 'black';
    const isEven = num !== 0 && num % 2 === 0;
    const isOdd = num !== 0 && num % 2 !== 0;

    for (const b of placedBets) {
      const amt = Number(b.amount) || 0;
      const kind = b.betType?.kind;
      const val = b.betType?.value;

      if (kind === 'number' && Number(val) === num) {
        hasDirectBet = true;
        payout += amt * 30; // standard straight up
      } else if (kind === 'color' && val === color) {
        payout += amt * 2;
      } else if (kind === 'parity') {
        if ((val === 'even' && isEven) || (val === 'odd' && isOdd)) {
          payout += amt * 2;
        }
      } else if (kind === 'range') {
        if ((val === '1-18' && num >= 1 && num <= 18) || (val === '19-36' && num >= 19 && num <= 36)) {
          payout += amt * 2;
        }
      } else if (kind === 'dozen') {
        if (
          (val === '1st12' && num >= 1 && num <= 12) ||
          (val === '2nd12' && num >= 13 && num <= 24) ||
          (val === '3rd12' && num >= 25 && num <= 36)
        ) {
          payout += amt * 3;
        }
      } else if (kind === 'column') {
        if (
          (val === 'col1' && num > 0 && num % 3 === 1) ||
          (val === 'col2' && num > 0 && num % 3 === 2) ||
          (val === 'col3' && num > 0 && num % 3 === 0)
        ) {
          payout += amt * 3;
        }
      }
    }

    pocketPayouts.push({
      number: num,
      payout,
      profit: totalPot - payout,
      hasDirectBet
    });
  }

  // Filter out any lightning numbers if there is a direct player bet on them
  const eligiblePockets = pocketPayouts.filter((p) => {
    if (lightningSet.has(p.number) && p.hasDirectBet) return false;
    return true;
  });

  const poolToUse = eligiblePockets.length > 0 ? eligiblePockets : pocketPayouts;

  // Rule 1: Find pockets with 0 payout liability (House keeps 100% of the pot!)
  const zeroPayoutPockets = poolToUse.filter((p) => p.payout === 0);
  if (zeroPayoutPockets.length > 0) {
    // Deterministic selection based on seed so animation is stable
    const seedVal = typeof roundSeed === 'number' ? roundSeed : 7;
    const chosen = zeroPayoutPockets[Math.abs(seedVal) % zeroPayoutPockets.length];
    return {
      defendedNumber: chosen.number,
      isProtectionTriggered: true,
      reason: `🛡️ ZERO LIABILITY DEFENSE: Pocket #${chosen.number} results in ₹0 player payout. 100% of ₹${totalPot} secured for House!`,
      netHouseProfit: totalPot
    };
  }

  // Rule 2: Pick pocket with maximum profit (lowest payout liability)
  poolToUse.sort((a, b) => b.profit - a.profit);
  const best = poolToUse[0];

  return {
    defendedNumber: best.number,
    isProtectionTriggered: true,
    reason: `🛡️ MAXIMUM HOUSE MARGIN DEFENSE: Pocket #${best.number} yields maximum net house profit (+₹${best.profit})`,
    netHouseProfit: best.profit
  };
}

// =========================================================================
// 6. VIP LUCKY SPIN WHEEL AUTO HOUSE PROTECTION ALGORITHM
// =========================================================================

export interface LuckyWheelDefenseResult {
  defendedIndex: number;
  defendedAmount: number;
  isProtectionTriggered: boolean;
  reason: string;
}

/**
 * Protects the House from heavy bonus drains on the Lucky Wheel by
 * steering outcomes away from high jackpot sectors (e.g. ₹5,000 / ₹2,500 / ₹1,000)
 * towards safe baseline rewards (e.g. ₹50 or ₹100).
 */
export function calculateLuckyWheelHouseDefense(
  sectors: Array<{ id: string; label: string; amount: number; color?: string }>
): LuckyWheelDefenseResult {
  const config = getUniversalHouseProtectionConfig();
  if (!config.isEnabled || !sectors || sectors.length === 0) {
    const idx = Math.floor(Math.random() * (sectors?.length || 1));
    return {
      defendedIndex: idx,
      defendedAmount: sectors?.[idx]?.amount || 50,
      isProtectionTriggered: false,
      reason: 'Standard RNG'
    };
  }

  // Find lowest reward sectors (e.g. <= ₹100)
  const sortedByAmount = sectors
    .map((s, idx) => ({ ...s, originalIdx: idx }))
    .sort((a, b) => a.amount - b.amount);

  // Take the lowest 30% of reward sectors
  const safeCount = Math.max(1, Math.floor(sectors.length * 0.35));
  const safePool = sortedByAmount.slice(0, safeCount);

  const chosen = safePool[Math.floor(Math.random() * safePool.length)];

  return {
    defendedIndex: chosen.originalIdx,
    defendedAmount: chosen.amount,
    isProtectionTriggered: true,
    reason: `🛡️ WHEEL DEFENSE: High jackpot sectors protected. Defended with safe ₹${chosen.amount} reward.`
  };
}

// =========================================================================
// 7. MASTER UNIVERSAL AUTO HOUSE DEFENSE GATEWAY FUNCTION
// =========================================================================

export type SupportedCasinoGame = 'andar_bahar' | 'dragon_tiger' | 'crash' | 'roulette' | 'supercar' | 'lucky_wheel';

export interface UniversalDefenseInvocationParams {
  game: SupportedCasinoGame;
  andarBahar?: { betsAndar: number; betsBahar: number; andarMult?: number; baharMult?: number };
  dragonTiger?: { betsDragon: number; betsTiger: number; betsTie?: number; dragonMult?: number; tigerMult?: number };
  crash?: { hasLiveBets: boolean; totalWager: number; autoCashTargets?: number[]; rng?: () => number };
  roulette?: { placedBets: any[]; roundSeed?: string | number; lightningNumbers?: number[] };
  supercar?: { redBets: number; blackBets: number; yellowBets: number; redMult?: number; blackMult?: number; yellowMult?: number };
  luckyWheel?: { sectors: Array<{ id: string; label: string; amount: number }> };
}

/**
 * Unified High-Level Function that guarantees House Protection across ANY game.
 * Call this function anywhere in the platform to instantly receive the protected outcome!
 */
export function executeUniversalAutoHouseDefense(params: UniversalDefenseInvocationParams): any {
  const config = getUniversalHouseProtectionConfig();
  if (!config.isEnabled) return null;

  switch (params.game) {
    case 'andar_bahar': {
      if (!params.andarBahar) return null;
      return calculateAndarBaharHouseDefense(
        params.andarBahar.betsAndar,
        params.andarBahar.betsBahar,
        params.andarBahar.andarMult || 1.95,
        params.andarBahar.baharMult || 1.95
      );
    }
    case 'dragon_tiger': {
      if (!params.dragonTiger) return null;
      return calculateDragonTigerHouseDefense(
        params.dragonTiger.betsDragon,
        params.dragonTiger.betsTiger,
        params.dragonTiger.betsTie || 0,
        params.dragonTiger.dragonMult || 2.0,
        params.dragonTiger.tigerMult || 2.0
      );
    }
    case 'crash': {
      if (!params.crash) return null;
      return calculateCrashHouseDefense(
        params.crash.hasLiveBets,
        params.crash.totalWager,
        params.crash.autoCashTargets || [],
        params.crash.rng || Math.random
      );
    }
    case 'roulette': {
      if (!params.roulette) return null;
      return calculateRouletteHouseDefense(
        params.roulette.placedBets,
        params.roulette.roundSeed,
        params.roulette.lightningNumbers
      );
    }
    case 'supercar': {
      if (!params.supercar) return null;
      return calculateSuperCarHouseDefense(
        params.supercar.redBets,
        params.supercar.blackBets,
        params.supercar.yellowBets,
        params.supercar.redMult || 2.0,
        params.supercar.blackMult || 2.8,
        params.supercar.yellowMult || 3.5
      );
    }
    case 'lucky_wheel': {
      if (!params.luckyWheel) return null;
      return calculateLuckyWheelHouseDefense(params.luckyWheel.sectors);
    }
    default:
      return null;
  }
}

// =========================================================================
// 8. TELEMETRY & SAFE FIRESTORE DATA CLEANER
// =========================================================================

/**
 * Eliminates all `undefined` values recursively to prevent Firestore errors:
 * "Unsupported field value: undefined". Replaces with null.
 */
export function sanitizeFirestoreData<T extends Record<string, any>>(data: T): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) {
      result[key] = null;
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
      result[key] = sanitizeFirestoreData(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Records a defended round to live House Protection telemetry in Firestore
 */
export async function recordHouseDefenseInterception(
  game: SupportedCasinoGame,
  profitSecured: number,
  reason: string
): Promise<void> {
  try {
    const current = getUniversalHouseProtectionConfig();
    const updatedCount = (current.totalRoundsDefended || 0) + 1;
    const updatedProfit = (current.totalProfitSecured || 0) + Math.max(0, Math.round(profitSecured));

    const updates: Partial<UniversalHouseProtectionConfig> = {
      totalRoundsDefended: updatedCount,
      totalProfitSecured: updatedProfit,
      lastDefendedGame: game,
      lastDefendedReason: reason,
      lastUpdated: new Date().toISOString()
    };

    activeProtectionConfig = { ...activeProtectionConfig, ...updates };

    const payload = sanitizeFirestoreData(updates);
    await setDoc(doc(db, 'system_config', 'house_protection'), payload, { merge: true });
  } catch (err) {
    console.warn('[House Defense Record Notice]:', err);
  }
}

