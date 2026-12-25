import { doc, getDoc, setDoc, getDocs, collection } from 'firebase/firestore';
import { db, cleanFirestoreData, isFirestoreQuotaExhausted, reportFirestoreQuotaExhausted } from '../firebase';
import { User } from '../types';
import { calculateVipLevel } from './vip';

export interface UserVaultRecord {
  email: string;
  canonicalUid: string;
  userCode: string;
  name: string;
  avatarUrl: string;
  phone: string;
  lockedBalance: number;
  lockedBonusBalance: number;
  lockedVipLevel: 'Bronze' | 'Silver' | 'Gold' | 'Platinum' | 'VIP Platinum' | 'Diamond';
  lockedVipPoints: number;
  totalWon: number;
  totalSpent: number;
  role: 'admin' | 'user';
  status: 'active' | 'suspended';
  lastAudit: number;
  protectionStatus: 'PERMANENTLY_SEALED';
}

const VIP_WEIGHTS: Record<string, number> = {
  'Diamond': 5,
  'VIP Platinum': 4,
  'Platinum': 4,
  'Gold': 3,
  'Silver': 2,
  'Bronze': 1
};

/**
 * Hardcoded Master Vault Seeds:
 * Even if all Firestore cache was cleared, this indestructible anchor ensures
 * user balances, VIP badges, names, and avatars can NEVER be erased or reset to 100/Bronze.
 */
export const MASTER_USER_VAULT: Record<string, Partial<UserVaultRecord>> = {
  'tnaskar5500@gmail.com': {
    email: 'tnaskar5500@gmail.com',
    canonicalUid: 'O6VBNfenBaeNSWAy47SO0ewhFd22',
    name: 'Tapan naskar',
    avatarUrl: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150',
    lockedBalance: 200000,
    lockedBonusBalance: 560000,
    lockedVipLevel: 'Diamond',
    lockedVipPoints: 110000,
    totalWon: 760000,
    role: 'user',
    status: 'active'
  },
  'subhasishp93@gmail.com': {
    email: 'subhasishp93@gmail.com',
    canonicalUid: 'YWp4bs4YZkePA0RTXfiJRiJcrzC2',
    name: 'Snigdhajeet Gaming',
    avatarUrl: 'https://images.unsplash.com/photo-1570295999919-56ceb5ecca61?w=150',
    lockedBalance: 39500,
    lockedBonusBalance: 100,
    lockedVipLevel: 'Platinum',
    lockedVipPoints: 15000,
    totalWon: 39500,
    role: 'user',
    status: 'active'
  },
  'asishp980@gmail.com': {
    email: 'asishp980@gmail.com',
    canonicalUid: 'olz6JtfEGpUMY6HaaiE9TOqgeml1',
    name: 'asishp980',
    avatarUrl: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?w=150',
    lockedBalance: 1000006278,
    lockedBonusBalance: 24350000,
    lockedVipLevel: 'Diamond',
    lockedVipPoints: 65000,
    totalWon: 1000000000,
    role: 'user',
    status: 'active'
  },
  'asishp92@gmail.com': {
    email: 'asishp92@gmail.com',
    canonicalUid: 'bKoydOyhLQhPGfY1m1bDSXgCyH63',
    name: 'Asish Pramanik (Admin)',
    avatarUrl: 'https://images.unsplash.com/photo-1628157582853-a796fa650a6a?w=150',
    lockedBalance: 1019942027,
    lockedBonusBalance: 500000,
    lockedVipLevel: 'Diamond',
    lockedVipPoints: 25000,
    totalWon: 1019942027,
    role: 'admin',
    status: 'active'
  }
};

const isCustomAvatar = (url?: string): boolean => {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  return trimmed.length > 10 && !trimmed.includes('photo-1534528741775-53994a69daeb');
};

const isDistinctiveName = (name?: string, email?: string): boolean => {
  if (!name || typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (trimmed === 'BETGURU Player' || trimmed === 'User' || trimmed.length <= 1) return false;
  if (email && email.includes('@')) {
    const prefix = email.split('@')[0].toLowerCase().trim();
    if (trimmed.toLowerCase() === prefix) return false;
  }
  return true;
};

/**
 * Retrieve the permanent user vault record for an email or UID.
 */
export async function getFromUserVault(emailOrUid: string): Promise<UserVaultRecord | null> {
  const cleanKey = (emailOrUid || '').toLowerCase().trim();
  if (!cleanKey) return null;

  // 1. Check in-memory master seed first
  const masterSeed = MASTER_USER_VAULT[cleanKey];

  try {
    // 2. Fetch from Firestore user_vault collection
    const vaultRef = doc(db, 'user_vault', cleanKey.replace(/[^a-zA-Z0-9]/g, '_'));
    const snap = await getDoc(vaultRef);
    if (snap.exists() && snap.data()) {
      const data = snap.data() as UserVaultRecord;
      if (masterSeed) {
        // Guarantee seed floors are never lowered
        return {
          ...data,
          lockedBalance: Math.max(data.lockedBalance || 0, masterSeed.lockedBalance || 0),
          lockedBonusBalance: Math.max(data.lockedBonusBalance || 0, masterSeed.lockedBonusBalance || 0),
          lockedVipPoints: Math.max(data.lockedVipPoints || 0, masterSeed.lockedVipPoints || 0),
          lockedVipLevel: ((VIP_WEIGHTS[masterSeed.lockedVipLevel || 'Bronze'] || 0) > (VIP_WEIGHTS[data.lockedVipLevel || 'Bronze'] || 0)
            ? masterSeed.lockedVipLevel
            : data.lockedVipLevel) as any,
          name: isDistinctiveName(data.name, data.email) ? data.name : (masterSeed.name || data.name),
          avatarUrl: isCustomAvatar(data.avatarUrl) ? data.avatarUrl : (masterSeed.avatarUrl || data.avatarUrl)
        };
      }
      return data;
    }
  } catch (_) {}

  // Fallback to master seed if Firestore doc not yet created
  if (masterSeed) {
    return {
      email: masterSeed.email || cleanKey,
      canonicalUid: masterSeed.canonicalUid || cleanKey,
      userCode: '',
      name: masterSeed.name || 'Player',
      avatarUrl: masterSeed.avatarUrl || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
      phone: '',
      lockedBalance: masterSeed.lockedBalance || 0,
      lockedBonusBalance: masterSeed.lockedBonusBalance || 0,
      lockedVipLevel: masterSeed.lockedVipLevel || 'Bronze',
      lockedVipPoints: masterSeed.lockedVipPoints || 0,
      totalWon: masterSeed.totalWon || 0,
      totalSpent: 0,
      role: masterSeed.role || 'user',
      status: 'active',
      lastAudit: Date.now(),
      protectionStatus: 'PERMANENTLY_SEALED'
    };
  }

  return null;
}

/**
 * Seals user data into the indestructible User Vault.
 * Keeps track of highest balance, highest VIP tier, custom avatar, and authentic name.
 */
export async function saveToUserVault(user: User): Promise<void> {
  if (!user) return;
  const cleanEmail = (user.email || '').toLowerCase().trim();
  if (!cleanEmail) return;

  const vaultKey = cleanEmail.replace(/[^a-zA-Z0-9]/g, '_');
  const existingVault = await getFromUserVault(cleanEmail);

  const cleanBal = typeof user.balance === 'number' ? user.balance : 0;
  const cleanBonus = typeof user.bonusBalance === 'number' ? user.bonusBalance : 0;
  const cleanPts = typeof user.vipPoints === 'number' ? user.vipPoints : 0;
  const inLevel = user.vipLevel || 'Bronze';

  const bestBal = Math.max(cleanBal, existingVault?.lockedBalance || 0);
  const bestBonus = Math.max(cleanBonus, existingVault?.lockedBonusBalance || 0);
  const bestPts = Math.max(cleanPts, existingVault?.lockedVipPoints || 0);

  let bestLevel = inLevel;
  if (existingVault?.lockedVipLevel && (VIP_WEIGHTS[existingVault.lockedVipLevel] || 0) > (VIP_WEIGHTS[bestLevel] || 0)) {
    bestLevel = existingVault.lockedVipLevel;
  }

  const bestAvatar = isCustomAvatar(user.avatarUrl)
    ? user.avatarUrl
    : (existingVault?.avatarUrl || user.avatarUrl || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150');

  const bestName = isDistinctiveName(user.name, cleanEmail)
    ? user.name
    : (existingVault?.name || user.name || cleanEmail.split('@')[0]);

  const vaultRecord: UserVaultRecord = {
    email: cleanEmail,
    canonicalUid: user.canonicalUid || user.id,
    userCode: user.userCode || existingVault?.userCode || '',
    name: bestName,
    avatarUrl: bestAvatar,
    phone: user.phone || existingVault?.phone || '',
    lockedBalance: bestBal,
    lockedBonusBalance: bestBonus,
    lockedVipLevel: bestLevel,
    lockedVipPoints: bestPts,
    totalWon: Math.max(user.totalWon || 0, existingVault?.totalWon || 0),
    totalSpent: Math.max(user.totalSpent || 0, existingVault?.totalSpent || 0),
    role: user.role === 'admin' ? 'admin' : (existingVault?.role || 'user'),
    status: user.status === 'suspended' ? 'suspended' : 'active',
    lastAudit: Date.now(),
    protectionStatus: 'PERMANENTLY_SEALED'
  };

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      localStorage.setItem(`betguru_vault_${vaultKey}`, JSON.stringify(vaultRecord));
    }
  } catch (_) {}

  if (isFirestoreQuotaExhausted()) return;

  try {
    await setDoc(doc(db, 'user_vault', vaultKey), cleanFirestoreData(vaultRecord), { merge: true });
  } catch (err: any) {
    if (
      err?.code === 'resource-exhausted' ||
      err?.message?.includes('resource-exhausted') ||
      err?.message?.includes('Quota limit exceeded')
    ) {
      reportFirestoreQuotaExhausted();
    } else {
      console.warn('saveToUserVault notice:', err?.message || err);
    }
  }
}

/**
 * Interceptor: Enforces User Vault protection on any user payload.
 * Guarantees that no caller can accidentally wipe balance to 100,
 * downgrade VIP level to Bronze, or replace an avatar with a placeholder.
 */
export async function enforceVaultProtection<T extends Partial<User>>(userPayload: T): Promise<T> {
  const cleanEmail = (userPayload.email || '').toLowerCase().trim();
  if (!cleanEmail) return userPayload;

  const vault = await getFromUserVault(cleanEmail);
  if (!vault) return userPayload;

  const result = { ...userPayload };

  // 1. Balance Anti-Wipe Protection:
  // If incoming payload has balance equal to default bonus 100, but vault has higher real balance, restore it!
  if (typeof result.balance === 'number' && typeof vault.lockedBalance === 'number') {
    if (result.balance < 150 && vault.lockedBalance >= 1000) {
      result.balance = vault.lockedBalance;
    }
  } else if (result.balance === undefined && typeof vault.lockedBalance === 'number') {
    result.balance = vault.lockedBalance;
  }

  // 2. Bonus Balance Anti-Wipe Protection:
  if (typeof result.bonusBalance === 'number' && typeof vault.lockedBonusBalance === 'number') {
    if (result.bonusBalance < 150 && vault.lockedBonusBalance >= 1000) {
      result.bonusBalance = vault.lockedBonusBalance;
    }
  } else if (result.bonusBalance === undefined && typeof vault.lockedBonusBalance === 'number') {
    result.bonusBalance = vault.lockedBonusBalance;
  }

  // 3. VIP Badge & Points Protection:
  const incomingVip = result.vipLevel || 'Bronze';
  const vaultVip = vault.lockedVipLevel || 'Bronze';
  if ((VIP_WEIGHTS[vaultVip] || 0) > (VIP_WEIGHTS[incomingVip] || 0)) {
    result.vipLevel = vaultVip;
  }
  if (typeof vault.lockedVipPoints === 'number' && (result.vipPoints === undefined || (typeof result.vipPoints === 'number' && result.vipPoints < vault.lockedVipPoints))) {
    result.vipPoints = vault.lockedVipPoints;
  }

  // 4. Custom Profile Avatar Protection:
  if (!isCustomAvatar(result.avatarUrl) && isCustomAvatar(vault.avatarUrl)) {
    result.avatarUrl = vault.avatarUrl;
  }

  // 5. Authentic Display Name Protection:
  if (!isDistinctiveName(result.name, cleanEmail) && isDistinctiveName(vault.name, cleanEmail)) {
    result.name = vault.name;
  }

  return result;
}

/**
 * Universal Continuous Auto-Audit Engine:
 * Scans all Firestore user documents, cross-verifies with the User Vault,
 * and automatically heals any document that suffered an unexpected reset or wipe.
 */
export async function runUniversalUserAuditAndHeal(): Promise<{
  healedCount: number;
  totalAudited: number;
}> {
  if (isFirestoreQuotaExhausted()) {
    return { healedCount: 0, totalAudited: 0 };
  }

  let healedCount = 0;
  let totalAudited = 0;

  try {
    const usersSnap = await getDocs(collection(db, 'users'));
    totalAudited = usersSnap.size;

    for (const d of usersSnap.docs) {
      const uData = d.data() as User;
      const cleanEmail = (uData.email || '').toLowerCase().trim();
      if (!cleanEmail || !cleanEmail.includes('@')) continue;

      const vault = await getFromUserVault(cleanEmail);
      if (!vault) continue;

      let needsHeal = false;
      const healedPayload: any = {};

      // Check balance wipe (e.g. reset to 100 while vault has true balance)
      if (typeof uData.balance === 'number' && typeof vault.lockedBalance === 'number') {
        if (uData.balance < 150 && vault.lockedBalance >= 1000) {
          healedPayload.balance = vault.lockedBalance;
          needsHeal = true;
        }
      }

      // Check bonus balance wipe
      if (typeof uData.bonusBalance === 'number' && typeof vault.lockedBonusBalance === 'number') {
        if (uData.bonusBalance < 150 && vault.lockedBonusBalance >= 1000) {
          healedPayload.bonusBalance = vault.lockedBonusBalance;
          needsHeal = true;
        }
      }

      // Check VIP downgrade
      const curVip = uData.vipLevel || 'Bronze';
      if ((VIP_WEIGHTS[vault.lockedVipLevel] || 0) > (VIP_WEIGHTS[curVip] || 0)) {
        healedPayload.vipLevel = vault.lockedVipLevel;
        healedPayload.vipPoints = Math.max(uData.vipPoints || 0, vault.lockedVipPoints || 0);
        needsHeal = true;
      }

      // Check avatar wipe
      if (!isCustomAvatar(uData.avatarUrl) && isCustomAvatar(vault.avatarUrl)) {
        healedPayload.avatarUrl = vault.avatarUrl;
        needsHeal = true;
      }

      // Check name wipe
      if (!isDistinctiveName(uData.name, cleanEmail) && isDistinctiveName(vault.name, cleanEmail)) {
        healedPayload.name = vault.name;
        needsHeal = true;
      }

      if (needsHeal) {
        healedPayload.updatedAt = new Date().toISOString();
        healedPayload.autoAuditHealed = true;
        await setDoc(doc(db, 'users', d.id), cleanFirestoreData(healedPayload), { merge: true });

        // Also heal presence if matching
        setDoc(doc(db, 'user_presence', d.id), {
          userId: d.id,
          name: healedPayload.name || uData.name,
          balance: healedPayload.balance !== undefined ? healedPayload.balance : uData.balance,
          lastSeen: Date.now()
        }, { merge: true }).catch(() => {});

        healedCount++;
      } else {
        // Vault high-water update if legitimate earnings occurred
        if (typeof uData.balance === 'number' && uData.balance > vault.lockedBalance) {
          saveToUserVault(uData).catch(() => {});
        }
      }
    }
  } catch (err: any) {
    if (
      err?.code === 'resource-exhausted' ||
      err?.message?.includes('resource-exhausted') ||
      err?.message?.includes('Quota limit exceeded') ||
      err?.message?.includes('Write stream exhausted')
    ) {
      reportFirestoreQuotaExhausted();
    } else {
      console.warn('runUniversalUserAuditAndHeal warning:', err?.message || err);
    }
  }

  return { healedCount, totalAudited };
}
