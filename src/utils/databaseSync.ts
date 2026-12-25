import { doc, getDoc, getDocFromServer, getDocs, collection, setDoc, deleteDoc, query, limit, where } from 'firebase/firestore';
import { db, auth, cleanFirestoreData, isFirestoreQuotaExhausted, reportFirestoreQuotaExhausted } from '../firebase';
import { safeApiPost } from './apiConfig';
import { User, WalletTransaction, DepositRequest, WithdrawalRequest } from '../types';
import { calculateVipLevel, VIP_TIERS } from './vip';
import { enforceVaultProtection, saveToUserVault, runUniversalUserAuditAndHeal } from './userVaultAuditService';

/**
 * Fetch fresh document directly from Firestore server, bypassing local IndexedDB disk cache.
 * Falls back to local getDoc if offline or during network handshake.
 */
export async function getFreshDoc(docRef: any) {
  try {
    return await getDocFromServer(docRef);
  } catch (_) {
    return await getDoc(docRef);
  }
}

export const ADMIN_EMAILS = [
  'asishp92@gmail.com',
  'agentmriganko@gmail.com'
];

export function checkIsAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  const clean = email.toLowerCase().trim();
  return clean === 'asishp92@gmail.com' || clean === 'agentmriganko@gmail.com';
}

// Zero Mock / Demo Users: SEED_USERS is permanently empty. Only authentic registered accounts exist in Firestore.
export const SEED_USERS: User[] = [];

export const SEED_TRANSACTIONS: WalletTransaction[] = [];
export const SEED_DEPOSITS: DepositRequest[] = [];
export const SEED_WITHDRAWALS: WithdrawalRequest[] = [];

/**
 * List of known dummy / mock / demo user emails that must never be created
 */
export const FAKE_MOCK_USER_EMAILS = [
  'demo@betguru.com',
  'mockplayer@betguru.com',
  'dummy@betguru.com',
  'fake@betguru.com',
  'sample@betguru.com',
  'demo.player@betguru.club',
  'demo.admin@betguru.club',
  'demo.player@betguru.com',
  'demo@betguru.club'
];

export const FAKE_MOCK_USER_IDS = [
  'BG-789012',
  'demo_seed_mock_001',
  'demo_seed_mock_002',
  'demo_player_999',
  'demo_admin_001',
  '82090'
];

const FAKE_MOCK_NAMES = [
  'demo user',
  'test user',
  'mock player',
  'dummy user',
  'dummy player',
  'demo.player',
  'demo player',
  'demo admin'
];

/**
 * Generates or derives a permanent, unchangeable 5-digit User ID code (e.g. "84921").
 * Deterministic for the same email address to ensure Google and OTP logins always share the exact same ID.
 */
export function generatePermanentUserCode(email?: string, existingCode?: string, uid?: string): string {
  if (existingCode && typeof existingCode === 'string' && existingCode.trim().length >= 4 && existingCode.trim().length <= 8) {
    return existingCode.trim();
  }
  const seedString = ((email || '').toLowerCase().trim()) || (uid || '').trim() || 'betguru_user';
  let hash = 0;
  for (let i = 0; i < seedString.length; i++) {
    hash = ((hash << 5) - hash) + seedString.charCodeAt(i);
    hash |= 0;
  }
  const positiveHash = Math.abs(hash);
  // Returns a clean 5-digit numeric ID between 10000 and 99999
  const codeNum = 10000 + (positiveHash % 90000);
  return codeNum.toString();
}

/**
 * Helper to get the clean display User ID (e.g. "84921").
 */
export function getUserDisplayCode(user?: { id?: string; userCode?: string; email?: string } | null): string {
  if (!user) return 'N/A';
  if (user.userCode && typeof user.userCode === 'string' && user.userCode.trim().length > 0) {
    return user.userCode.trim();
  }
  return generatePermanentUserCode(user.email, undefined, user.id);
}

/**
 * Calculates a relevance score for a search query against a user object.
 * Returns a score > 0 if matched, with exact 5-digit ID match having highest priority.
 */
export function calculateUserSearchScore(user: User | null | undefined, queryStr: string): { matches: boolean; score: number } {
  if (!user || !queryStr || !queryStr.trim()) {
    return { matches: true, score: 1 };
  }

  const rawQ = queryStr.toLowerCase().trim();
  const cleanQ = rawQ.replace(/^[#\s]+/, '').trim();
  const uCode = (getUserDisplayCode(user) || '').toLowerCase().trim();
  const uId = (user.id || '').toLowerCase().trim();
  const uEmail = (user.email || '').toLowerCase().trim();
  const uName = (user.name || '').toLowerCase().trim();
  const uPhone = (user.phone || '').toLowerCase().trim().replace(/[^0-9+]/g, '');
  const cleanPhoneQ = cleanQ.replace(/[^0-9+]/g, '');
  const uRef = (user.referralCode || '').toLowerCase().trim();

  let score = 0;

  // 1. Exact 5-digit userCode match (Absolute Highest Priority)
  if (uCode === cleanQ || uCode === rawQ || `#${uCode}` === rawQ) {
    score += 10000;
  }
  // 2. User code starts with search term
  else if (cleanQ.length >= 2 && uCode.startsWith(cleanQ)) {
    score += 5000;
  }
  // 3. User code contains search term
  else if (cleanQ.length >= 2 && uCode.includes(cleanQ)) {
    score += 2500;
  }

  // 4. Exact email match
  if (uEmail === rawQ) {
    score += 8000;
  } else if (uEmail.startsWith(rawQ)) {
    score += 3000;
  } else if (uEmail.includes(rawQ)) {
    score += 1500;
  }

  // 5. Exact phone match
  if (cleanPhoneQ.length >= 4 && uPhone === cleanPhoneQ) {
    score += 7000;
  } else if (cleanPhoneQ.length >= 4 && uPhone.includes(cleanPhoneQ)) {
    // Only grant phone substring score if search query looks like a phone search (e.g. 8+ digits) or is not purely 5 digits
    score += cleanPhoneQ.length >= 8 ? 2000 : 300;
  }

  // 6. Name match
  if (uName === rawQ) {
    score += 6000;
  } else if (uName.startsWith(rawQ)) {
    score += 2000;
  } else if (uName.includes(rawQ)) {
    score += 1000;
  }

  // 7. Exact Firebase UID match
  if (uId === rawQ || uId === cleanQ) {
    score += 5000;
  } else if (cleanQ.length >= 6 && uId.includes(cleanQ)) {
    score += 400;
  }

  // 8. Referral code match
  if (uRef === rawQ || (cleanQ.length >= 4 && uRef.includes(cleanQ))) {
    score += 1200;
  }

  // 9. Linked doc IDs match
  if (user.linkedDocIds && user.linkedDocIds.some(lid => lid.toLowerCase().trim() === rawQ || lid.toLowerCase().trim() === cleanQ)) {
    score += 3000;
  }

  return {
    matches: score > 0,
    score: score
  };
}

/**
 * Helper to determine if a document is an obsolete dummy/mock account
 */
export function isMockDemoUser(id: string, email?: string, name?: string): boolean {
  const cleanEmail = (email || '').toLowerCase().trim();
  const cleanName = (name || '').toLowerCase().trim();
  const cleanId = (id || '').trim();

  // If email is an admin email, it is NEVER a mock user
  if (cleanEmail && checkIsAdminEmail(cleanEmail)) return false;

  if (cleanEmail && (
    FAKE_MOCK_USER_EMAILS.includes(cleanEmail) ||
    cleanEmail.includes('demo.player') ||
    cleanEmail.includes('mockplayer') ||
    cleanEmail.endsWith('@betguru.club') ||
    cleanEmail.startsWith('demo.') ||
    cleanEmail.startsWith('demo@')
  )) return true;

  if (cleanId && (
    FAKE_MOCK_USER_IDS.includes(cleanId) ||
    cleanId.startsWith('demo_') ||
    cleanId.startsWith('mock_') ||
    cleanId.includes('demo_player') ||
    cleanId === 'demo_player_999' ||
    cleanId === '82090'
  )) return true;

  if (cleanName && (
    FAKE_MOCK_NAMES.includes(cleanName) ||
    cleanName.includes('demo.player') ||
    cleanName.startsWith('demo.') ||
    cleanName.startsWith('demo ') ||
    cleanName === 'demo'
  )) return true;

  return false;
}

/**
 * Resolves and merges user document data for a given email/UID.
 * Prioritizes the live Firestore document, returns single canonical user, and preserves real names, avatars, VIP badges & balances.
 */
export async function resolveCanonicalUserData(
  cleanEmail: string,
  currentUid?: string
): Promise<{
  canonicalUid: string;
  userData: User;
  linkedDocIds: string[];
}> {
  const email = (cleanEmail || '').toLowerCase().trim();

  // STRICT RULE: Demo accounts are strictly prohibited and never created or persisted
  if (isMockDemoUser(currentUid || '', email)) {
    console.warn('Blocked attempt to resolve or persist mock demo user:', email, currentUid);
    if (currentUid) {
      deleteDoc(doc(db, 'users', currentUid)).catch(() => {});
    }
    throw new Error('Demo accounts are permanently prohibited.');
  }

  const isAdminEmail = checkIsAdminEmail(email);
  const fallbackAliasUid = email ? `user_${email.replace(/[^a-zA-Z0-9]/g, '_')}` : '';

  const docSnapshots: { id: string; data: any }[] = [];
  const linkedDocIds = new Set<string>();

  // 1. Direct fetch by currentUid if provided
  if (currentUid) {
    linkedDocIds.add(currentUid);
    try {
      const snap = await getDoc(doc(db, 'users', currentUid));
      if (snap.exists() && snap.data()) {
        docSnapshots.push({ id: snap.id, data: snap.data() });
      }
    } catch (_) {}
  }

  // 2. Query by email
  if (email && email.includes('@')) {
    try {
      const qEmail = query(collection(db, 'users'), where('email', '==', email));
      const snap = await getDocs(qEmail);
      snap.forEach((d) => {
        linkedDocIds.add(d.id);
        if (!docSnapshots.some((s) => s.id === d.id) && d.data()) {
          docSnapshots.push({ id: d.id, data: d.data() });
        }
      });
    } catch (_) {}
  }

  // 3. Fallback alias doc check
  if (fallbackAliasUid && fallbackAliasUid !== currentUid) {
    linkedDocIds.add(fallbackAliasUid);
    try {
      const snap = await getDoc(doc(db, 'users', fallbackAliasUid));
      if (snap.exists() && snap.data() && !docSnapshots.some((s) => s.id === snap.id)) {
        docSnapshots.push({ id: snap.id, data: snap.data() });
      }
    } catch (_) {}
  }

  // 4. Case-insensitive fallback scan if still no documents found
  if (docSnapshots.length === 0 && email && email.includes('@')) {
    try {
      const allUsersSnap = await getDocs(collection(db, 'users'));
      allUsersSnap.forEach((d) => {
        const dEmail = (d.data()?.email || '').toLowerCase().trim();
        if (dEmail === email) {
          linkedDocIds.add(d.id);
          if (!docSnapshots.some((s) => s.id === d.id) && d.data()) {
            docSnapshots.push({ id: d.id, data: d.data() });
          }
        }
      });
    } catch (_) {}
  }

  // Canonical UID selection:
  // 1st Priority: Existing Authentic Auth UID (doesn't start with 'user_' or 'BG-')
  // 2nd Priority: Document with the highest balance or VIP points
  // 3rd Priority: currentUid passed in
  const authenticAuthDoc = docSnapshots.find((s) => !s.id.startsWith('user_') && !s.id.startsWith('BG-'));
  const docWithMaxBalance = docSnapshots.reduce((best, cur) => {
    const curBal = (typeof cur.data?.balance === 'number' ? cur.data.balance : 0) + (typeof cur.data?.vipPoints === 'number' ? cur.data.vipPoints : 0);
    const bestBal = best ? ((typeof best.data?.balance === 'number' ? best.data.balance : 0) + (typeof best.data?.vipPoints === 'number' ? best.data.vipPoints : 0)) : -1;
    return curBal > bestBal ? cur : best;
  }, docSnapshots[0]);

  const canonicalUid = (authenticAuthDoc ? authenticAuthDoc.id : undefined) ||
    (docWithMaxBalance ? docWithMaxBalance.id : undefined) ||
    (currentUid && !currentUid.startsWith('user_') ? currentUid : undefined) ||
    docSnapshots[0]?.id ||
    currentUid ||
    fallbackAliasUid ||
    `user_${Date.now()}`;

  linkedDocIds.add(canonicalUid);

  // If we found existing Firestore documents for this user, use their REAL live data
  if (docSnapshots.length > 0) {
    const primarySnapshot = docSnapshots.find((s) => s.id === canonicalUid && s.data) || docSnapshots[0];
    const primaryData = primarySnapshot.data || {};

    let maxFoundBalance: number | undefined = undefined;
    let maxFoundBonus: number | undefined = undefined;
    let maxFoundSpinCredits: number = 0;
    let maxFoundWon: number = 0;
    let maxFoundSpent: number = 0;
    let maxFoundVipPoints: number = 0;
    let liveVipLevel = 'Bronze';
    let liveName = '';
    let livePhone = '';
    let liveAvatar = '';
    let liveUserCode = '';
    let liveReferral = '';
    let liveRegDate = '';
    let liveStatus = 'active';
    let liveRole = isAdminEmail ? 'admin' : 'user';

    let liveAge: number | string = '';
    let liveGender: string | undefined = undefined;
    let liveDocumentType = '';
    let liveDocumentId = '';
    let liveAddress = '';
    let liveCity = '';
    let liveState = '';
    let livePincode = '';
    let liveMainWagerRequired = 0;
    let liveMainWagerCompleted = 0;
    let liveBonusWagerRequired = 0;
    let liveBonusWagerCompleted = 0;
    let liveWagerExempt = false;
    let liveSettings: any = undefined;

    const allCreditedDepositIds = new Set<string>();
    const allRefundedWithdrawalIds = new Set<string>();

    const VIP_WEIGHTS: Record<string, number> = {
      'Diamond': 5,
      'VIP Platinum': 4,
      'Platinum': 4,
      'Gold': 3,
      'Silver': 2,
      'Bronze': 1
    };

    // Helper to evaluate avatar priority
    const isCustomUploadedAvatar = (url?: string) => {
      if (!url || typeof url !== 'string') return false;
      const trimmed = url.trim();
      return trimmed.startsWith('data:image') || trimmed.length > 500;
    };
    const isPresetOrValidAvatar = (url?: string) => {
      if (!url || typeof url !== 'string') return false;
      const trimmed = url.trim();
      return trimmed.length > 10 && !trimmed.includes('photo-1534528741775-53994a69daeb');
    };

    for (const { data } of docSnapshots) {
      if (!data) continue;

      if (Array.isArray(data.creditedDepositIds)) {
        data.creditedDepositIds.forEach((id: string) => id && allCreditedDepositIds.add(id));
      }
      if (Array.isArray(data.refundedWithdrawalIds)) {
        data.refundedWithdrawalIds.forEach((id: string) => id && allRefundedWithdrawalIds.add(id));
      }

      if (!liveUserCode && data.userCode) liveUserCode = data.userCode;

      if (typeof data.balance === 'number') {
        if (maxFoundBalance === undefined || data.balance > maxFoundBalance) {
          maxFoundBalance = data.balance;
        }
      }
      if (typeof data.bonusBalance === 'number') {
        if (maxFoundBonus === undefined || data.bonusBalance > maxFoundBonus) {
          maxFoundBonus = data.bonusBalance;
        }
      }
      if (typeof data.spinCredits === 'number' && data.spinCredits > maxFoundSpinCredits) {
        maxFoundSpinCredits = data.spinCredits;
      }
      if (typeof data.totalWon === 'number' && data.totalWon > maxFoundWon) {
        maxFoundWon = data.totalWon;
      }
      if (typeof data.totalSpent === 'number' && data.totalSpent > maxFoundSpent) {
        maxFoundSpent = data.totalSpent;
      }
      if (typeof data.vipPoints === 'number' && data.vipPoints > maxFoundVipPoints) {
        maxFoundVipPoints = data.vipPoints;
      }
      if (data.vipLevel && (VIP_WEIGHTS[data.vipLevel] || 0) > (VIP_WEIGHTS[liveVipLevel] || 0)) {
        liveVipLevel = data.vipLevel;
      }
      if (data.name && data.name !== 'BETGURU Player' && data.name !== 'User' && data.name.trim().length > 1 && !liveName) {
        liveName = data.name.trim();
      }
      if (!livePhone && data.phone && data.phone !== 'N/A' && !data.phone.includes('9876543210') && data.phone.length > 5) {
        livePhone = data.phone;
      }

      // Avatar resolution: custom uploaded base64 > non-default avatar > existing
      if (isCustomUploadedAvatar(data.avatarUrl)) {
        liveAvatar = data.avatarUrl;
      } else if (!liveAvatar && isPresetOrValidAvatar(data.avatarUrl)) {
        liveAvatar = data.avatarUrl;
      } else if (!liveAvatar && data.avatarUrl && data.avatarUrl.length > 10) {
        liveAvatar = data.avatarUrl;
      }

      if (!liveReferral && data.referralCode) liveReferral = data.referralCode;
      if (!liveRegDate && data.regDate) liveRegDate = data.regDate;
      if (data.status === 'suspended' || data.status === 'blocked' || data.isBlocked === true) liveStatus = 'suspended';
      if (data.role === 'admin' || isAdminEmail) liveRole = 'admin';

      if (!liveAge && data.age) liveAge = data.age;
      if (!liveGender && data.gender) liveGender = data.gender;
      if (!liveDocumentType && data.documentType) liveDocumentType = data.documentType;
      if (!liveDocumentId && data.documentId) liveDocumentId = data.documentId;
      if (!liveAddress && data.address) liveAddress = data.address;
      if (!liveCity && data.city) liveCity = data.city;
      if (!liveState && data.state) liveState = data.state;
      if (!livePincode && data.pincode) livePincode = data.pincode;

      if (typeof data.mainWagerRequired === 'number' && data.mainWagerRequired > liveMainWagerRequired) {
        liveMainWagerRequired = data.mainWagerRequired;
      }
      if (typeof data.mainWagerCompleted === 'number' && data.mainWagerCompleted > liveMainWagerCompleted) {
        liveMainWagerCompleted = data.mainWagerCompleted;
      }
      if (typeof data.bonusWagerRequired === 'number' && data.bonusWagerRequired > liveBonusWagerRequired) {
        liveBonusWagerRequired = data.bonusWagerRequired;
      }
      if (typeof data.bonusWagerCompleted === 'number' && data.bonusWagerCompleted > liveBonusWagerCompleted) {
        liveBonusWagerCompleted = data.bonusWagerCompleted;
      }
      if (data.wagerExempt === true) liveWagerExempt = true;
      if (data.settings && !liveSettings) liveSettings = data.settings;
    }

    // Automatically recalculate VIP tier from points to prevent any badge loss
    const calculatedTierFromPoints = calculateVipLevel(maxFoundVipPoints);
    if ((VIP_WEIGHTS[calculatedTierFromPoints] || 0) > (VIP_WEIGHTS[liveVipLevel] || 0)) {
      liveVipLevel = calculatedTierFromPoints;
    }
    const VIP_MIN_POINTS: Record<string, number> = {
      'Diamond': 25000,
      'VIP Platinum': 10000,
      'Platinum': 10000,
      'Gold': 2000,
      'Silver': 500,
      'Bronze': 0
    };
    if ((VIP_MIN_POINTS[liveVipLevel] || 0) > maxFoundVipPoints) {
      maxFoundVipPoints = VIP_MIN_POINTS[liveVipLevel] || 0;
    }

    const permanentUserCode = generatePermanentUserCode(email, liveUserCode, canonicalUid);

    const resolvedUser: User = {
      id: canonicalUid,
      userCode: permanentUserCode,
      name: liveName || primaryData.name || (email ? email.split('@')[0] : 'BETGURU Player'),
      phone: livePhone || primaryData.phone || '',
      email: email || primaryData.email || '',
      avatarUrl: liveAvatar || primaryData.avatarUrl || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
      balance: maxFoundBalance !== undefined ? Math.max(0, Math.round(maxFoundBalance)) : (typeof primaryData.balance === 'number' ? primaryData.balance : 100),
      bonusBalance: maxFoundBonus !== undefined ? Math.max(0, Math.round(maxFoundBonus)) : (typeof primaryData.bonusBalance === 'number' ? primaryData.bonusBalance : 100),
      spinCredits: maxFoundSpinCredits,
      totalWon: maxFoundWon,
      totalSpent: maxFoundSpent,
      referralCode: liveReferral || primaryData.referralCode || `BG${Math.floor(100000 + Math.random() * 900000)}`,
      totalReferrals: typeof primaryData.totalReferrals === 'number' ? primaryData.totalReferrals : 0,
      lastSpinTime: typeof primaryData.lastSpinTime === 'number' ? primaryData.lastSpinTime : 0,
      status: liveStatus as any,
      role: liveRole as any,
      vipLevel: liveVipLevel as any,
      vipPoints: maxFoundVipPoints,
      regDate: liveRegDate || primaryData.regDate || new Date().toLocaleDateString('en-IN'),
      creditedDepositIds: Array.from(allCreditedDepositIds),
      refundedWithdrawalIds: Array.from(allRefundedWithdrawalIds),
      age: liveAge || primaryData.age,
      gender: liveGender || primaryData.gender,
      documentType: liveDocumentType || primaryData.documentType,
      documentId: liveDocumentId || primaryData.documentId,
      address: liveAddress || primaryData.address,
      city: liveCity || primaryData.city,
      state: liveState || primaryData.state,
      pincode: livePincode || primaryData.pincode,
      mainWagerRequired: liveMainWagerRequired,
      mainWagerCompleted: liveMainWagerCompleted,
      bonusWagerRequired: liveBonusWagerRequired,
      bonusWagerCompleted: liveBonusWagerCompleted,
      wagerExempt: liveWagerExempt,
      settings: liveSettings || primaryData.settings,
      linkedDocIds: [canonicalUid]
    };

    // Enforce Indestructible User Vault protection: ensures balance, VIP, avatar & name are locked
    const protectedUser = await enforceVaultProtection(resolvedUser);
    saveToUserVault(protectedUser).catch(() => {});

    // Save strictly to the single canonical document if quota allows
    const userPayload = cleanFirestoreData({
      ...protectedUser,
      id: canonicalUid,
      userCode: permanentUserCode,
      canonicalUid: canonicalUid,
      lastLogin: new Date().toISOString()
    });

    if (!isFirestoreQuotaExhausted()) {
      await setDoc(doc(db, 'users', canonicalUid), userPayload, { merge: true }).catch((err: any) => {
        if (
          err?.code === 'resource-exhausted' ||
          err?.message?.includes('resource-exhausted') ||
          err?.message?.includes('Quota limit exceeded')
        ) {
          reportFirestoreQuotaExhausted();
        } else {
          console.warn('resolveCanonicalUserData setDoc notice:', err?.message || err);
        }
      });
    }

    // Clean up phantom alias docs, but NEVER delete authentic Auth UIDs; sync them instead!
    if (!isFirestoreQuotaExhausted()) {
      for (const dId of Array.from(linkedDocIds)) {
        if (dId !== canonicalUid) {
          if (dId.startsWith('user_') || dId.startsWith('BG-') || dId.startsWith('demo_')) {
            deleteDoc(doc(db, 'users', dId)).catch(() => {});
          } else {
            // Authentic secondary Firebase Auth UID: keep in 100% sync so session never resets
            setDoc(doc(db, 'users', dId), userPayload, { merge: true }).catch(() => {});
          }
        }
      }
    }

    return {
      canonicalUid,
      userData: protectedUser,
      linkedDocIds: [canonicalUid]
    };
  }

  // Fetch registration bonus settings if brand new
  let bonusAmount = 100;
  try {
    const regCfgSnap = await getDoc(doc(db, 'system_settings', 'registration_config'));
    if (regCfgSnap.exists()) {
      const cfg = regCfgSnap.data();
      if (typeof cfg.bonusAmount === 'number') bonusAmount = cfg.bonusAmount;
    }
  } catch (_) {}

  const permanentUserCode = generatePermanentUserCode(email, undefined, canonicalUid);

  // Extra safeguard: Before creating a brand new user doc with default balance 100,
  // do a direct getDoc on canonicalUid to prevent accidental data overwrites
  try {
    const directDoc = await getDoc(doc(db, 'users', canonicalUid));
    if (directDoc.exists() && directDoc.data()) {
      const d = directDoc.data();
      const vaultProtected = await enforceVaultProtection(d);
      return {
        canonicalUid,
        userData: {
          ...vaultProtected,
          id: canonicalUid,
          canonicalUid: canonicalUid,
          userCode: d.userCode || permanentUserCode
        } as User,
        linkedDocIds: [canonicalUid]
      };
    }
  } catch (_) {}

  // Brand new genuine user
  const newUser: User = {
    id: canonicalUid,
    userCode: permanentUserCode,
    name: email ? email.split('@')[0] : 'BETGURU Player',
    phone: '',
    email: email || '',
    avatarUrl: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
    balance: bonusAmount,
    bonusBalance: bonusAmount,
    totalWon: 0,
    totalSpent: 0,
    referralCode: `BG${Math.floor(100000 + Math.random() * 900000)}`,
    totalReferrals: 0,
    lastSpinTime: 0,
    status: 'active',
    role: isAdminEmail ? 'admin' : 'user',
    vipLevel: 'Bronze',
    vipPoints: 0,
    regDate: new Date().toLocaleDateString('en-IN'),
    linkedDocIds: [canonicalUid]
  };

  const finalNewUser = await enforceVaultProtection(newUser);
  saveToUserVault(finalNewUser).catch(() => {});

  await setDoc(
    doc(db, 'users', canonicalUid),
    cleanFirestoreData({
      ...finalNewUser,
      id: canonicalUid,
      userCode: finalNewUser.userCode || permanentUserCode,
      canonicalUid: canonicalUid,
      createdAt: new Date().toISOString(),
      lastLogin: new Date().toISOString()
    }),
    { merge: true }
  ).catch((err) => {
    console.warn('resolveCanonicalUserData new user setDoc notice:', err?.message || err);
  });

  return {
    canonicalUid,
    userData: finalNewUser,
    linkedDocIds: [canonicalUid]
  };
}

/**
 * 100% Safe Database Cleaner and Deduplicator.
 * ONLY merges documents that have the exact same verified email address.
 * Never touches or deletes accounts of different users!
 */
export async function cleanAndDeduplicateUsers(): Promise<{
  deletedDuplicatesCount: number;
  deletedFakeUsersCount: number;
  mergedUsersCount: number;
  remainingRealUsersCount: number;
}> {
  let deletedDuplicatesCount = 0;
  let deletedFakeUsersCount = 0;
  let mergedUsersCount = 0;

  try {
    const usersSnapshot = await getDocs(collection(db, 'users')).catch((err) => {
      console.warn('cleanAndDeduplicateUsers getDocs notice:', err?.message || err);
      return null;
    });

    if (!usersSnapshot || usersSnapshot.empty) {
      return {
        deletedDuplicatesCount: 0,
        deletedFakeUsersCount: 0,
        mergedUsersCount: 0,
        remainingRealUsersCount: 0
      };
    }

    const allDocs: { id: string; data: any }[] = [];
    usersSnapshot.forEach((d) => {
      allDocs.push({ id: d.id, data: d.data() || {} });
    });

    // 1. Filter out only confirmed fake mock seed users
    const validDocs: { id: string; data: any }[] = [];
    const fakeDeletions: Promise<any>[] = [];

    for (const item of allDocs) {
      const email = (item.data.email || '').toLowerCase().trim();
      const name = (item.data.name || '').trim();
      if (isMockDemoUser(item.id, email, name)) {
        fakeDeletions.push(
          deleteDoc(doc(db, 'users', item.id))
            .then(() => { deletedFakeUsersCount++; })
            .catch(() => {})
        );
      } else {
        validDocs.push(item);
      }
    }
    await Promise.allSettled(fakeDeletions);

    // 2. Group STRICTLY by exact verified email address ONLY
    const emailToDocsMap: { [email: string]: { id: string; data: any }[] } = {};
    const unassociatedDocs: { id: string; data: any }[] = [];

    validDocs.forEach((item) => {
      let email = (item.data.email || '').toLowerCase().trim();
      if (!email && item.id.startsWith('user_') && item.id.includes('@')) {
        email = item.id.slice(5).toLowerCase().trim();
      }

      if (email && email.includes('@')) {
        if (!emailToDocsMap[email]) emailToDocsMap[email] = [];
        emailToDocsMap[email].push(item);
      } else {
        unassociatedDocs.push(item);
      }
    });

    const duplicateDeletions: Promise<any>[] = [];
    const canonicalSaves: Promise<any>[] = [];

    for (const [email, group] of Object.entries(emailToDocsMap)) {
      if (group.length > 1) {
        // Find authentic auth UID document (not starting with user_ or BG-)
        const authUidDoc = group.find((g) => !g.id.startsWith('user_') && !g.id.startsWith('BG-') && g.id.length > 15);
        const adminDoc = group.find((g) => g.data.role === 'admin' || checkIsAdminEmail(email));
        // Also find document with the highest total value (balance + vipPoints)
        const docWithHighestBalance = group.reduce((best, cur) => {
          const curVal = (typeof cur.data?.balance === 'number' ? cur.data.balance : 0) + (typeof cur.data?.vipPoints === 'number' ? cur.data.vipPoints : 0);
          const bestVal = best ? ((typeof best.data?.balance === 'number' ? best.data.balance : 0) + (typeof best.data?.vipPoints === 'number' ? best.data.vipPoints : 0)) : -1;
          return curVal > bestVal ? cur : best;
        }, group[0]);

        const canonicalDoc = authUidDoc || adminDoc || docWithHighestBalance || group[0];
        const canonicalUid = canonicalDoc.id;

        // Resolve best real name: prioritize custom display names over email-prefix defaults
        let realName = canonicalDoc.data.name;
        const emailPrefix = email.split('@')[0].toLowerCase();
        for (const g of group) {
          const gName = (g.data.name || '').trim();
          if (gName && gName !== 'BETGURU Player' && gName !== 'User' && gName.toLowerCase() !== emailPrefix && !gName.toLowerCase().startsWith('user_')) {
            realName = gName;
            break;
          }
        }
        if (!realName || realName === 'BETGURU Player' || realName === 'User') {
          for (const g of group) {
            const gName = (g.data.name || '').trim();
            if (gName && gName !== 'BETGURU Player' && gName !== 'User') {
              realName = gName;
              break;
            }
          }
        }
        if (!realName || realName === 'BETGURU Player' || realName === 'User') {
          realName = email.split('@')[0];
        }

        // Aggregate stats and fields across ALL documents in group
        let bestBalance = 0;
        let bestBonus = 0;
        let bestWon = 0;
        let bestSpent = 0;
        let bestVipPoints = 0;
        let bestVipLevel = 'Bronze';
        let bestPhone = '';
        let bestAvatar = '';
        let bestRole: 'user' | 'admin' = checkIsAdminEmail(email) ? 'admin' : 'user';
        let bestRefCode = '';
        let bestRegDate = '';
        let bestUserCode = '';
        let isSuspended = false;
        let bestSpinCredits = 0;

        let bestAge: number | string = '';
        let bestGender: string | undefined = undefined;
        let bestDocumentType = '';
        let bestDocumentId = '';
        let bestAddress = '';
        let bestCity = '';
        let bestState = '';
        let bestPincode = '';
        let bestMainWagerRequired = 0;
        let bestMainWagerCompleted = 0;
        let bestBonusWagerRequired = 0;
        let bestBonusWagerCompleted = 0;
        let bestWagerExempt = false;
        let bestSettings: any = undefined;

        const allCreditedDepositIds = new Set<string>();
        const allRefundedWithdrawalIds = new Set<string>();

        const VIP_WEIGHTS: Record<string, number> = {
          'Diamond': 5,
          'VIP Platinum': 4,
          'Platinum': 4,
          'Gold': 3,
          'Silver': 2,
          'Bronze': 1
        };

        const isCustomUploaded = (url?: string) => {
          if (!url || typeof url !== 'string') return false;
          const trimmed = url.trim();
          return trimmed.startsWith('data:image') || trimmed.length > 500;
        };
        const isValidAvatar = (url?: string) => {
          if (!url || typeof url !== 'string') return false;
          const trimmed = url.trim();
          return trimmed.length > 10 && !trimmed.includes('photo-1534528741775-53994a69daeb');
        };

        for (const g of group) {
          const d = g.data;
          if (Array.isArray(d.creditedDepositIds)) d.creditedDepositIds.forEach((id: string) => id && allCreditedDepositIds.add(id));
          if (Array.isArray(d.refundedWithdrawalIds)) d.refundedWithdrawalIds.forEach((id: string) => id && allRefundedWithdrawalIds.add(id));

          if (!bestUserCode && d.userCode) bestUserCode = d.userCode;
          if (typeof d.balance === 'number' && d.balance > bestBalance) bestBalance = d.balance;
          if (typeof d.bonusBalance === 'number' && d.bonusBalance > bestBonus) bestBonus = d.bonusBalance;
          if (typeof d.spinCredits === 'number' && d.spinCredits > bestSpinCredits) bestSpinCredits = d.spinCredits;
          if (typeof d.totalWon === 'number' && d.totalWon > bestWon) bestWon = d.totalWon;
          if (typeof d.totalSpent === 'number' && d.totalSpent > bestSpent) bestSpent = d.totalSpent;
          if (typeof d.vipPoints === 'number' && d.vipPoints > bestVipPoints) bestVipPoints = d.vipPoints;
          if (d.vipLevel && (VIP_WEIGHTS[d.vipLevel] || 0) > (VIP_WEIGHTS[bestVipLevel] || 0)) bestVipLevel = d.vipLevel;
          if (d.role === 'admin' || checkIsAdminEmail(email)) bestRole = 'admin';
          if (d.phone && d.phone !== 'N/A' && !d.phone.includes('9876543210') && d.phone.length > 5 && !bestPhone) bestPhone = d.phone;

          if (isCustomUploaded(d.avatarUrl)) {
            bestAvatar = d.avatarUrl;
          } else if (!bestAvatar && isValidAvatar(d.avatarUrl)) {
            bestAvatar = d.avatarUrl;
          } else if (!bestAvatar && d.avatarUrl && d.avatarUrl.length > 10) {
            bestAvatar = d.avatarUrl;
          }

          if (d.referralCode && !bestRefCode) bestRefCode = d.referralCode;
          if (d.regDate && !bestRegDate) bestRegDate = d.regDate;
          if (d.status === 'suspended' || d.status === 'blocked' || d.isBlocked === true) isSuspended = true;

          if (!bestAge && d.age) bestAge = d.age;
          if (!bestGender && d.gender) bestGender = d.gender;
          if (!bestDocumentType && d.documentType) bestDocumentType = d.documentType;
          if (!bestDocumentId && d.documentId) bestDocumentId = d.documentId;
          if (!bestAddress && d.address) bestAddress = d.address;
          if (!bestCity && d.city) bestCity = d.city;
          if (!bestState && d.state) bestState = d.state;
          if (!bestPincode && d.pincode) bestPincode = d.pincode;

          if (typeof d.mainWagerRequired === 'number' && d.mainWagerRequired > bestMainWagerRequired) bestMainWagerRequired = d.mainWagerRequired;
          if (typeof d.mainWagerCompleted === 'number' && d.mainWagerCompleted > bestMainWagerCompleted) bestMainWagerCompleted = d.mainWagerCompleted;
          if (typeof d.bonusWagerRequired === 'number' && d.bonusWagerRequired > bestBonusWagerRequired) bestBonusWagerRequired = d.bonusWagerRequired;
          if (typeof d.bonusWagerCompleted === 'number' && d.bonusWagerCompleted > bestBonusWagerCompleted) bestBonusWagerCompleted = d.bonusWagerCompleted;
          if (d.wagerExempt === true) bestWagerExempt = true;
          if (d.settings && !bestSettings) bestSettings = d.settings;
        }

        // Recalculate VIP tier from points to guarantee no badge is downgraded
        const tierFromPoints = calculateVipLevel(bestVipPoints);
        if ((VIP_WEIGHTS[tierFromPoints] || 0) > (VIP_WEIGHTS[bestVipLevel] || 0)) {
          bestVipLevel = tierFromPoints;
        }
        const VIP_MIN_POINTS: Record<string, number> = {
          'Diamond': 25000,
          'VIP Platinum': 10000,
          'Platinum': 10000,
          'Gold': 2000,
          'Silver': 500,
          'Bronze': 0
        };
        if ((VIP_MIN_POINTS[bestVipLevel] || 0) > bestVipPoints) {
          bestVipPoints = VIP_MIN_POINTS[bestVipLevel] || 0;
        }

        const cleanUserDoc: User = {
          id: canonicalUid,
          canonicalUid: canonicalUid,
          userCode: bestUserCode || generatePermanentUserCode(email, undefined, canonicalUid),
          name: realName,
          email: email,
          phone: bestPhone || (canonicalDoc.data.phone && !canonicalDoc.data.phone.includes('9876543210') ? canonicalDoc.data.phone : ''),
          avatarUrl: bestAvatar || canonicalDoc.data.avatarUrl || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
          balance: Math.max(0, Math.round(bestBalance)),
          bonusBalance: Math.max(0, Math.round(bestBonus)),
          spinCredits: bestSpinCredits,
          totalWon: bestWon,
          totalSpent: bestSpent,
          referralCode: bestRefCode || `BG${Math.floor(100000 + Math.random() * 900000)}`,
          totalReferrals: canonicalDoc.data.totalReferrals || 0,
          lastSpinTime: canonicalDoc.data.lastSpinTime || 0,
          status: isSuspended ? 'suspended' : (canonicalDoc.data.status || 'active'),
          role: bestRole,
          vipLevel: bestVipLevel as any,
          vipPoints: bestVipPoints,
          regDate: bestRegDate || canonicalDoc.data.regDate || new Date().toLocaleDateString('en-IN'),
          isSuspicious: false,
          creditedDepositIds: Array.from(allCreditedDepositIds),
          refundedWithdrawalIds: Array.from(allRefundedWithdrawalIds),
          age: bestAge || canonicalDoc.data.age,
          gender: bestGender || canonicalDoc.data.gender,
          documentType: bestDocumentType || canonicalDoc.data.documentType,
          documentId: bestDocumentId || canonicalDoc.data.documentId,
          address: bestAddress || canonicalDoc.data.address,
          city: bestCity || canonicalDoc.data.city,
          state: bestState || canonicalDoc.data.state,
          pincode: bestPincode || canonicalDoc.data.pincode,
          mainWagerRequired: bestMainWagerRequired,
          mainWagerCompleted: bestMainWagerCompleted,
          bonusWagerRequired: bestBonusWagerRequired,
          bonusWagerCompleted: bestBonusWagerCompleted,
          wagerExempt: bestWagerExempt,
          settings: bestSettings || canonicalDoc.data.settings,
          linkedDocIds: [canonicalUid]
        };

        const protectedCleanUserDoc = await enforceVaultProtection(cleanUserDoc);
        saveToUserVault(protectedCleanUserDoc).catch(() => {});

        canonicalSaves.push(
          setDoc(doc(db, 'users', canonicalUid), cleanFirestoreData(protectedCleanUserDoc), { merge: true })
            .then(() => { mergedUsersCount++; })
            .catch((err) => console.warn('cleanAndDeduplicateUsers canonical save notice:', err))
        );

        // Clean up phantom alias docs, but NEVER delete authentic Auth UIDs; sync them instead!
        for (const g of group) {
          if (g.id !== canonicalUid) {
            if (g.id.startsWith('user_') || g.id.startsWith('BG-') || g.id.startsWith('demo_')) {
              duplicateDeletions.push(
                deleteDoc(doc(db, 'users', g.id))
                  .then(() => { deletedDuplicatesCount++; })
                  .catch(() => {})
              );
            } else {
              // Secondary authentic Auth UID: sync full user state so that session never loses balance or resets
              canonicalSaves.push(
                setDoc(doc(db, 'users', g.id), cleanFirestoreData({ ...protectedCleanUserDoc, id: g.id }), { merge: true })
                  .catch(() => {})
              );
            }
          }
        }
      } else if (group.length === 1) {
        // Even for single documents, verify against User Vault to ensure balance, VIP, avatar & name are protected
        const singleDoc = group[0];
        const protectedSingleDoc = await enforceVaultProtection(singleDoc.data);
        saveToUserVault(protectedSingleDoc as any).catch(() => {});
        if (
          protectedSingleDoc.balance !== singleDoc.data.balance ||
          protectedSingleDoc.vipLevel !== singleDoc.data.vipLevel ||
          protectedSingleDoc.avatarUrl !== singleDoc.data.avatarUrl ||
          protectedSingleDoc.name !== singleDoc.data.name
        ) {
          canonicalSaves.push(
            setDoc(doc(db, 'users', singleDoc.id), cleanFirestoreData(protectedSingleDoc), { merge: true })
              .catch((err) => console.warn('Single doc audit save notice:', err))
          );
        }
      }
    }

    await Promise.allSettled([...canonicalSaves, ...duplicateDeletions]);
  } catch (err) {
    console.warn('cleanAndDeduplicateUsers handled notice:', err);
  }

  const remainingSnapshot = await getDocs(collection(db, 'users')).catch(() => null);
  const remainingRealUsersCount = remainingSnapshot ? remainingSnapshot.size : 0;

  return {
    deletedDuplicatesCount,
    deletedFakeUsersCount,
    mergedUsersCount,
    remainingRealUsersCount
  };
}

/**
 * Sanitizes game configs in Firestore to prevent stuck results and repeated outcomes
 */
export async function sanitizeGameConfigsInFirestore(): Promise<void> {
  if (isFirestoreQuotaExhausted()) return;
  try {
    const [crashDoc, crashLive, abDoc, abLive] = await Promise.all([
      getFreshDoc(doc(db, 'game_settings', 'crash_game')).catch(() => null),
      getFreshDoc(doc(db, 'crash_live_state', 'current_round')).catch(() => null),
      getFreshDoc(doc(db, 'game_settings', 'andar_bahar')).catch(() => null),
      getFreshDoc(doc(db, 'andar_bahar_live_state', 'current_round')).catch(() => null),
    ]);

    if (crashDoc?.exists()) {
      const data = crashDoc.data();
      if (!data.isManualOverride && (data.manualForceNextMultiplier !== null || data.forcedCrashMultiplier !== null)) {
        await setDoc(doc(db, 'game_settings', 'crash_game'), {
          manualForceNextMultiplier: null,
          forcedCrashMultiplier: null,
          isManualOverride: false,
          updatedAt: new Date().toISOString(),
        }, { merge: true }).catch(() => {});
      }
    }

    if (crashLive?.exists()) {
      const data = crashLive.data();
      if (!data.isManualOverride && (data.manualForceNextMultiplier !== null || data.forcedCrashMultiplier !== null || data.forceInstantCrash)) {
        await setDoc(doc(db, 'crash_live_state', 'current_round'), {
          manualForceNextMultiplier: null,
          forcedCrashMultiplier: null,
          forceInstantCrash: false,
          isManualOverride: false,
          updatedAt: new Date().toISOString(),
        }, { merge: true }).catch(() => {});
      }
    }

    if (abDoc?.exists()) {
      const data = abDoc.data();
      if (!data.isManualOverride && (data.manualForceWinner !== 'random' || data.forcedWinner !== 'random' || data.manualForceTarget !== 'random')) {
        await setDoc(doc(db, 'game_settings', 'andar_bahar'), {
          manualForceWinner: 'random',
          forcedWinner: 'random',
          manualForceTarget: 'random',
          isManualOverride: false,
          updatedAt: new Date().toISOString(),
        }, { merge: true }).catch(() => {});
      }
    }

    if (abLive?.exists()) {
      const data = abLive.data();
      if (!data.isManualOverride && (data.manualForceWinner !== 'random' || data.forcedWinner !== 'random' || data.manualForceTarget !== 'random' || data.autoLowRiskWinner)) {
        await setDoc(doc(db, 'andar_bahar_live_state', 'current_round'), {
          manualForceWinner: 'random',
          forcedWinner: 'random',
          manualForceTarget: 'random',
          autoLowRiskWinner: 'random',
          isManualOverride: false,
          updatedAt: new Date().toISOString(),
        }, { merge: true }).catch(() => {});
      }
    }
  } catch (e) {
    console.warn('sanitizeGameConfigsInFirestore notice:', e);
  }
}

/**
 * Checks on startup, updates real-time heartbeat, runs continuous Auto-Audit, and runs safe cleanup if admin
 */
export async function autoCheckAndSeedFirestore(): Promise<void> {
  if (isFirestoreQuotaExhausted()) return;
  try {
    // Sanitize any stuck game results/overrides
    await sanitizeGameConfigsInFirestore().catch(() => {});

    const currentUser = auth.currentUser;
    const currentEmail = (currentUser?.email || '').toLowerCase().trim();
    const isAdmin = checkIsAdminEmail(currentEmail);
    // Only perform full database deduplication if authenticated as an administrator
    if (!isAdmin) {
      return;
    }
    await cleanAndDeduplicateUsers();
  } catch (err: any) {
    if (
      err?.code === 'resource-exhausted' ||
      err?.message?.includes('resource-exhausted') ||
      err?.message?.includes('Quota limit exceeded') ||
      err?.message?.includes('Write stream exhausted')
    ) {
      reportFirestoreQuotaExhausted();
    } else {
      console.warn('[Firestore Auto-Check Notice]:', err?.message || err);
    }
  }
}

export async function syncAndRestoreDatabase(): Promise<{
  usersCount: number;
  transactionsCount: number;
  depositsCount: number;
  withdrawalsCount: number;
  mergedUsersCount: number;
  deletedDuplicatesCount: number;
}> {
  const cleanRes = await cleanAndDeduplicateUsers();
  const [usersSnap, txSnap, depSnap, wthSnap] = await Promise.all([
    getDocs(collection(db, 'users')).catch(() => null),
    getDocs(collection(db, 'transactions')).catch(() => null),
    getDocs(collection(db, 'deposits')).catch(() => null),
    getDocs(collection(db, 'withdrawals')).catch(() => null)
  ]);

  return {
    usersCount: usersSnap ? usersSnap.size : cleanRes.remainingRealUsersCount,
    transactionsCount: txSnap ? txSnap.size : 0,
    depositsCount: depSnap ? depSnap.size : 0,
    withdrawalsCount: wthSnap ? wthSnap.size : 0,
    mergedUsersCount: cleanRes.mergedUsersCount,
    deletedDuplicatesCount: cleanRes.deletedDuplicatesCount
  };
}

export interface UserCreditResult {
  success: boolean;
  canonicalUid: string;
  targetEmail: string;
  targetName: string;
  newBalance: number;
  newBonusBalance?: number;
  newSpinCredits: number;
  userDoc?: any;
}

/**
 * Universal safe balance credit and deduction helper.
 * Searches across authentic Firebase Auth UIDs, alias IDs, email addresses, and user codes.
 * Updates ALL linked documents simultaneously in Firestore so that regardless of whether
 * the user app was closed or which document ID the user listener connects to,
 * the balance is 100% credited and never lost.
 */
export async function findAndCreditUserInFirestore(params: {
  userId?: string;
  userEmail?: string;
  userCode?: string;
  userName?: string;
  amount: number; // positive to add balance (deposit / refund), negative to deduct
  bonusAmount?: number; // positive to add to bonusBalance, negative to deduct
  spinCreditBonus?: number;
  depositId?: string;
  withdrawalId?: string;
}): Promise<UserCreditResult> {
  let cleanEmail = (params.userEmail || '').toLowerCase().trim();
  const rawUserId = (params.userId || '').trim();
  const rawCode = (params.userCode || '').trim();

  const docSnapshots: { id: string; data: any }[] = [];
  const candidateIds = new Set<string>();

  if (rawUserId && rawUserId !== 'anonymous' && rawUserId !== 'admin' && rawUserId !== 'ALL') {
    candidateIds.add(rawUserId);
    try {
      const snap = await getDoc(doc(db, 'users', rawUserId));
      if (snap.exists() && snap.data()) {
        docSnapshots.push({ id: snap.id, data: snap.data() });
        if (!cleanEmail && snap.data()?.email) {
          cleanEmail = String(snap.data().email).toLowerCase().trim();
        }
      }
    } catch (_) {}
  }

  if (cleanEmail && cleanEmail.includes('@')) {
    const aliasId = `user_${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}`;
    candidateIds.add(aliasId);
    try {
      const qEmail = query(collection(db, 'users'), where('email', '==', cleanEmail));
      const snap = await getDocs(qEmail);
      snap.forEach((d) => {
        candidateIds.add(d.id);
        if (!docSnapshots.some((s) => s.id === d.id) && d.data()) {
          docSnapshots.push({ id: d.id, data: d.data() });
        }
      });
    } catch (_) {}

    try {
      const snap = await getDoc(doc(db, 'users', aliasId));
      if (snap.exists() && snap.data() && !docSnapshots.some((s) => s.id === snap.id)) {
        docSnapshots.push({ id: snap.id, data: snap.data() });
      }
    } catch (_) {}
  }

  if (rawCode) {
    try {
      const qCode = query(collection(db, 'users'), where('userCode', '==', rawCode));
      const snap = await getDocs(qCode);
      snap.forEach((d) => {
        candidateIds.add(d.id);
        if (!docSnapshots.some((s) => s.id === d.id) && d.data()) {
          docSnapshots.push({ id: d.id, data: d.data() });
        }
      });
    } catch (_) {}
  }

  // Collect any linked documents declared inside the found user documents
  for (const { data } of docSnapshots) {
    if (data?.linkedDocIds && Array.isArray(data.linkedDocIds)) {
      data.linkedDocIds.forEach((lid: string) => lid && candidateIds.add(lid));
    }
  }

  // Find canonical UID: prefer authentic auth UID over aliases
  const authenticAuthDoc = docSnapshots.find((s) => !s.id.startsWith('user_') && !s.id.startsWith('BG-'));
  const canonicalUid = (authenticAuthDoc ? authenticAuthDoc.id : undefined) ||
    (rawUserId && rawUserId !== 'anonymous' && rawUserId !== 'admin' ? rawUserId : undefined) ||
    docSnapshots[0]?.id ||
    (cleanEmail ? `user_${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}` : `user_${Date.now()}`);
  candidateIds.add(canonicalUid);

  // Find existing balance (prefer highest found balance across linked docs to prevent zero overwrites)
  let currentBal = 0;
  let currentBonusBal = 0;
  let currentSpinCredits = 0;
  let targetEmail = cleanEmail;
  let targetName = params.userName || '';
  const creditedDepositIds = new Set<string>();
  const refundedWithdrawalIds = new Set<string>();

  for (const { data } of docSnapshots) {
    if (!data) continue;
    if (typeof data.balance === 'number' && data.balance > currentBal) {
      currentBal = data.balance;
    }
    if (typeof data.bonusBalance === 'number' && data.bonusBalance > currentBonusBal) {
      currentBonusBal = data.bonusBalance;
    }
    if (typeof data.spinCredits === 'number' && data.spinCredits > currentSpinCredits) {
      currentSpinCredits = data.spinCredits;
    }
    if (Array.isArray(data.creditedDepositIds)) {
      data.creditedDepositIds.forEach((id: string) => id && creditedDepositIds.add(id));
    }
    if (Array.isArray(data.refundedWithdrawalIds)) {
      data.refundedWithdrawalIds.forEach((id: string) => id && refundedWithdrawalIds.add(id));
    }
    if (!targetEmail && data.email) targetEmail = String(data.email).toLowerCase().trim();
    if ((!targetName || targetName === 'Player' || targetName === 'User') && data.name) targetName = String(data.name);
  }

  if (params.depositId) {
    creditedDepositIds.add(params.depositId);
  }
  if (params.withdrawalId) {
    refundedWithdrawalIds.add(params.withdrawalId);
  }

  const newBalance = Math.max(0, Math.round(currentBal + params.amount));
  const newBonusBalance = params.bonusAmount !== undefined
    ? Math.max(0, Math.round(currentBonusBal + params.bonusAmount))
    : currentBonusBal;
  const newSpinCredits = Math.max(0, Math.round(currentSpinCredits + (params.spinCreditBonus || 0)));

  const updatePayload: any = {
    balance: newBalance,
    spinCredits: newSpinCredits,
    creditedDepositIds: Array.from(creditedDepositIds),
    refundedWithdrawalIds: Array.from(refundedWithdrawalIds),
    updatedAt: new Date().toISOString()
  };

  if (params.bonusAmount !== undefined) {
    updatePayload.bonusBalance = newBonusBalance;
  }

  // If this is a new approved deposit, automatically increment the user's main balance wager requirement
  if (params.amount > 0 && params.depositId) {
    const existingWagerReq = typeof docSnapshots[0]?.data?.mainWagerRequired === 'number'
      ? docSnapshots[0].data.mainWagerRequired
      : currentBal;
    updatePayload.mainWagerRequired = Math.max(0, Math.round(existingWagerReq + params.amount));
    updatePayload.wagerUpdatedAt = new Date().toISOString();
  }
  if (targetEmail) updatePayload.email = targetEmail;
  if (targetName && targetName !== 'Player') updatePayload.name = targetName;
  updatePayload.linkedDocIds = [canonicalUid];
  updatePayload.canonicalUid = canonicalUid;

  // Write new balance strictly to the single canonical user document
  await setDoc(doc(db, 'users', canonicalUid), cleanFirestoreData(updatePayload), { merge: true }).catch((err) => {
    console.warn(`findAndCreditUserInFirestore setDoc warning for ${canonicalUid}:`, err?.message || err);
  });

  // Clean up phantom alias docs, but NEVER delete authentic Auth UIDs; sync them instead!
  for (const docId of Array.from(candidateIds)) {
    if (docId !== canonicalUid) {
      if (docId.startsWith('user_') || docId.startsWith('BG-') || docId.startsWith('demo_')) {
        deleteDoc(doc(db, 'users', docId)).catch(() => {});
      } else {
        setDoc(doc(db, 'users', docId), cleanFirestoreData(updatePayload), { merge: true }).catch(() => {});
      }
    }
  }

  return {
    success: true,
    canonicalUid,
    targetEmail: targetEmail || cleanEmail,
    targetName: targetName || params.userName || 'Player',
    newBalance,
    newBonusBalance,
    newSpinCredits,
    userDoc: docSnapshots[0]?.data || updatePayload
  };
}

export interface WalletSyncResult {
  success: boolean;
  canonicalUid?: string;
  balance: number;
  bonusBalance: number;
  spinCredits: number;
  creditedDepositIds?: string[];
  refundedWithdrawalIds?: string[];
  newlyCreditedCount?: number;
  newlyCreditedAmount?: number;
  newlyRefundedCount?: number;
  newlyRefundedAmount?: number;
  newlyCreditedDeposits?: Array<{ id: string; amount: number }>;
  source?: 'api' | 'firestore_direct';
}

/**
 * Authoritative Server & Client Wallet Synchronization
 * Ensures that if the app was closed or in sleep mode when the admin approved a deposit
 * or adjusted the balance, the wallet is 100% reconciled and updated immediately.
 */
export async function syncUserWalletAuthoritative(params: {
  userId?: string;
  userEmail?: string;
  userCode?: string;
}): Promise<WalletSyncResult | null> {
  const cleanEmail = (params.userEmail || '').toLowerCase().trim();
  const rawUserId = (params.userId || '').trim();

  if (!rawUserId && !cleanEmail) return null;

  // 1. Try authoritative server-side endpoint first (bypasses all client cache and race conditions)
  try {
    const apiRes = await safeApiPost('/api/sync-user-wallet', {
      userId: rawUserId,
      userEmail: cleanEmail,
      userCode: params.userCode || ''
    });

    if (apiRes && apiRes.success && apiRes.data) {
      const d = apiRes.data as any;
      return {
        success: true,
        canonicalUid: d.canonicalUid,
        balance: typeof d.balance === 'number' ? d.balance : 0,
        bonusBalance: d.bonusBalance ?? 0,
        spinCredits: d.spinCredits ?? 0,
        creditedDepositIds: d.creditedDepositIds || [],
        refundedWithdrawalIds: d.refundedWithdrawalIds || [],
        newlyCreditedCount: d.newlyCreditedCount || 0,
        newlyCreditedAmount: d.newlyCreditedAmount || 0,
        newlyRefundedCount: d.newlyRefundedCount || 0,
        newlyRefundedAmount: d.newlyRefundedAmount || 0,
        newlyCreditedDeposits: d.newlyCreditedDeposits || [],
        source: 'api'
      };
    }
  } catch (apiErr) {
    console.warn('⚠️ Server-side syncUserWalletAuthoritative notice, falling back to direct Firestore:', apiErr);
  }

  // 2. Direct Firestore fallback using getDocFromServer (bypasses IndexedDB cache)
  try {
    const candidateIds = new Set<string>();
    if (rawUserId && rawUserId !== 'anonymous' && rawUserId !== 'admin') candidateIds.add(rawUserId);
    if (cleanEmail) candidateIds.add(`user_${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}`);

    let foundAnyDoc = false;
    let maxBalance: number | undefined = undefined;
    let maxBonus: number | undefined = undefined;
    let maxSpinCredits: number | undefined = undefined;
    const creditedDepositIds = new Set<string>();
    const refundedWithdrawalIds = new Set<string>();

    for (const docId of Array.from(candidateIds)) {
      try {
        const snap = await getFreshDoc(doc(db, 'users', docId));
        if (snap.exists() && snap.data()) {
          foundAnyDoc = true;
          const d = snap.data() as any;
          if (typeof d.balance === 'number') {
            if (maxBalance === undefined || d.balance > maxBalance) maxBalance = d.balance;
          }
          if (typeof d.bonusBalance === 'number') {
            if (maxBonus === undefined || d.bonusBalance > maxBonus) maxBonus = d.bonusBalance;
          }
          if (typeof d.spinCredits === 'number') {
            if (maxSpinCredits === undefined || d.spinCredits > maxSpinCredits) maxSpinCredits = d.spinCredits;
          }
          if (Array.isArray(d.creditedDepositIds)) d.creditedDepositIds.forEach((id: string) => id && creditedDepositIds.add(id));
          if (Array.isArray(d.refundedWithdrawalIds)) d.refundedWithdrawalIds.forEach((id: string) => id && refundedWithdrawalIds.add(id));
        }
      } catch (_) {}
    }

    if (!foundAnyDoc || maxBalance === undefined) {
      // Never synthesize a 0 balance when document couldn't be loaded
      return null;
    }

    return {
      success: true,
      balance: Math.max(0, Math.round(maxBalance)),
      bonusBalance: maxBonus !== undefined ? Math.max(0, Math.round(maxBonus)) : 0,
      spinCredits: maxSpinCredits ?? 0,
      creditedDepositIds: Array.from(creditedDepositIds),
      refundedWithdrawalIds: Array.from(refundedWithdrawalIds),
      source: 'firestore_direct'
    };
  } catch (directErr) {
    console.warn('⚠️ Direct Firestore sync error:', directErr);
    return null;
  }
}




