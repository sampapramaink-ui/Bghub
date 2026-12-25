import { getAdminFirestore } from './_firebaseAdminHelper.js';

const MASTER_USER_VAULT = {
  'tnaskar5500@gmail.com': {
    email: 'tnaskar5500@gmail.com',
    canonicalUid: 'O6VBNfenBaeNSWAy47SO0ewhFd22',
    name: 'Tapan naskar',
    avatarUrl: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150',
    lockedBalance: 200000,
    lockedBonusBalance: 560000,
    lockedVipLevel: 'Diamond',
    lockedVipPoints: 110000,
    role: 'user'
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
    role: 'user'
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
    role: 'user'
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
    role: 'admin'
  }
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  try {
    const { userId, userEmail, userCode } = req.body || {};
    const cleanEmail = (userEmail || '').toLowerCase().trim();
    const rawUserId = (userId || '').trim();

    if (!rawUserId && !cleanEmail) {
      return res.status(400).json({ success: false, error: 'userId or userEmail is required' });
    }

    const db = getAdminFirestore();
    if (!db) {
      return res.status(200).json({
        success: false,
        error: 'Firestore Admin SDK not initialized',
      });
    }

    const candidateDocIds = new Set();
    if (rawUserId && rawUserId !== 'anonymous' && rawUserId !== 'admin') {
      candidateDocIds.add(rawUserId);
    }
    const fallbackAlias = cleanEmail ? `user_${cleanEmail.replace(/[^a-zA-Z0-9]/g, '_')}` : '';
    if (fallbackAlias) {
      candidateDocIds.add(fallbackAlias);
    }

    // 1. Gather all existing user documents matching ID or email
    const docSnapshots = [];

    // Query by direct IDs
    for (const docId of Array.from(candidateDocIds)) {
      try {
        const snap = await db.collection('users').doc(docId).get();
        if (snap.exists && snap.data()) {
          docSnapshots.push({ id: snap.id, ref: snap.ref, data: snap.data() });
        }
      } catch (_) {}
    }

    // Query by email
    if (cleanEmail && cleanEmail.includes('@')) {
      try {
        const qEmailSnap = await db.collection('users').where('email', '==', cleanEmail).get();
        qEmailSnap.docs.forEach((d) => {
          candidateDocIds.add(d.id);
          if (!docSnapshots.some((s) => s.id === d.id)) {
            docSnapshots.push({ id: d.id, ref: d.ref, data: d.data() });
          }
        });
      } catch (_) {}
    }

    // Expand linkedDocIds
    for (const { data } of docSnapshots) {
      if (Array.isArray(data.linkedDocIds)) {
        data.linkedDocIds.forEach((lid) => lid && candidateDocIds.add(lid));
      }
    }

    // Indestructible User Vault Lookup
    let vaultRecord = null;
    if (cleanEmail) {
      if (MASTER_USER_VAULT[cleanEmail]) {
        vaultRecord = { ...MASTER_USER_VAULT[cleanEmail] };
      }
      try {
        const vKey = cleanEmail.replace(/[^a-zA-Z0-9]/g, '_');
        const vSnap = await db.collection('user_vault').doc(vKey).get();
        if (vSnap.exists && vSnap.data()) {
          const vData = vSnap.data();
          vaultRecord = {
            ...vaultRecord,
            ...vData,
            lockedBalance: Math.max(vaultRecord?.lockedBalance || 0, vData.lockedBalance || 0),
            lockedBonusBalance: Math.max(vaultRecord?.lockedBonusBalance || 0, vData.lockedBonusBalance || 0),
            lockedVipPoints: Math.max(vaultRecord?.lockedVipPoints || 0, vData.lockedVipPoints || 0),
          };
        }
      } catch (_) {}
    }

    // Pick canonical document
    const authenticAuthDoc = docSnapshots.find((s) => !s.id.startsWith('user_') && !s.id.startsWith('BG-'));
    const canonicalUid = (authenticAuthDoc ? authenticAuthDoc.id : undefined) ||
      (vaultRecord?.canonicalUid ? vaultRecord.canonicalUid : undefined) ||
      (rawUserId && rawUserId !== 'anonymous' ? rawUserId : undefined) ||
      docSnapshots[0]?.id ||
      fallbackAlias;

    candidateDocIds.add(canonicalUid);

    // Read current balance across candidate documents
    let currentBalance = 0;
    let currentBonusBalance = 0;
    let currentSpinCredits = 0;
    let resolvedName = 'Player';
    let resolvedAvatar = '';
    let resolvedVipLevel = 'Bronze';
    let resolvedVipPoints = 0;
    let resolvedUserCode = userCode || '';
    const creditedDepositIds = new Set();
    const refundedWithdrawalIds = new Set();

    const VIP_WEIGHTS = {
      'Diamond': 5,
      'VIP Platinum': 4,
      'Platinum': 4,
      'Gold': 3,
      'Silver': 2,
      'Bronze': 1
    };

    for (const { data } of docSnapshots) {
      if (!data) continue;
      if (typeof data.balance === 'number' && data.balance > currentBalance) {
        currentBalance = data.balance;
      }
      if (typeof data.bonusBalance === 'number' && data.bonusBalance > currentBonusBalance) {
        currentBonusBalance = data.bonusBalance;
      }
      if (typeof data.spinCredits === 'number' && data.spinCredits > currentSpinCredits) {
        currentSpinCredits = data.spinCredits;
      }
      if (Array.isArray(data.creditedDepositIds)) {
        data.creditedDepositIds.forEach((id) => id && creditedDepositIds.add(id));
      }
      if (Array.isArray(data.refundedWithdrawalIds)) {
        data.refundedWithdrawalIds.forEach((id) => id && refundedWithdrawalIds.add(id));
      }
      if (!resolvedName || resolvedName === 'Player') {
        if (data.name && data.name.length > 1 && data.name !== 'BETGURU Player' && data.name !== 'User') {
          resolvedName = data.name;
        }
      }
      if (!resolvedAvatar && data.avatarUrl && !data.avatarUrl.includes('photo-1534528741775-53994a69daeb')) {
        resolvedAvatar = data.avatarUrl;
      }
      if (data.vipLevel && (VIP_WEIGHTS[data.vipLevel] || 0) > (VIP_WEIGHTS[resolvedVipLevel] || 0)) {
        resolvedVipLevel = data.vipLevel;
      }
      if (typeof data.vipPoints === 'number' && data.vipPoints > resolvedVipPoints) {
        resolvedVipPoints = data.vipPoints;
      }
      if (!resolvedUserCode && data.userCode) {
        resolvedUserCode = data.userCode;
      }
    }

    // Apply indestructible vault floors
    if (vaultRecord) {
      if (typeof vaultRecord.lockedBalance === 'number' && vaultRecord.lockedBalance > currentBalance) {
        currentBalance = vaultRecord.lockedBalance;
      }
      if (typeof vaultRecord.lockedBonusBalance === 'number' && vaultRecord.lockedBonusBalance > currentBonusBalance) {
        currentBonusBalance = vaultRecord.lockedBonusBalance;
      }
      if (vaultRecord.lockedVipLevel && (VIP_WEIGHTS[vaultRecord.lockedVipLevel] || 0) > (VIP_WEIGHTS[resolvedVipLevel] || 0)) {
        resolvedVipLevel = vaultRecord.lockedVipLevel;
      }
      if (typeof vaultRecord.lockedVipPoints === 'number' && vaultRecord.lockedVipPoints > resolvedVipPoints) {
        resolvedVipPoints = vaultRecord.lockedVipPoints;
      }
      if (vaultRecord.name && (!resolvedName || resolvedName === 'Player')) {
        resolvedName = vaultRecord.name;
      }
      if (vaultRecord.avatarUrl && !resolvedAvatar) {
        resolvedAvatar = vaultRecord.avatarUrl;
      }
    }

    // 2. Query all approved deposits for this user to detect any uncredited deposits
    let uncreditedApprovedDepositAmount = 0;
    let uncreditedBonusSpins = 0;
    let newlyCreditedCount = 0;
    const newlyCreditedDepositDetails = [];

    try {
      const depSnaps = await db.collection('deposits').where('status', '==', 'approved').get();
      depSnaps.docs.forEach((d) => {
        const dep = d.data();
        const depId = d.id;
        const depUserId = (dep.userId || dep.uid || '').trim();
        const depEmail = (dep.userEmail || dep.email || '').toLowerCase().trim();
        const depCode = (dep.userCode || '').trim();

        // Match deposit to user
        const isMatch = (
          (rawUserId && depUserId === rawUserId) ||
          (canonicalUid && depUserId === canonicalUid) ||
          (cleanEmail && depEmail === cleanEmail) ||
          (candidateDocIds.has(depUserId)) ||
          (resolvedUserCode && depCode === resolvedUserCode)
        );

        if (isMatch) {
          const amt = Number(dep.amount) || 0;
          if (!creditedDepositIds.has(depId)) {
            creditedDepositIds.add(depId);
            uncreditedApprovedDepositAmount += amt;
            if (amt >= 1000) {
              uncreditedBonusSpins += Math.floor(amt / 1000);
            }
            newlyCreditedCount++;
            newlyCreditedDepositDetails.push({ id: depId, amount: amt });
          }
        }
      });
    } catch (depErr) {
      console.warn('Silent notice querying deposits:', depErr.message);
    }

    // 3. Query all rejected withdrawals for this user to detect any unrefunded amounts
    let unrefundedRejectedWithdrawalAmount = 0;
    let newlyRefundedCount = 0;

    try {
      const wthSnaps = await db.collection('withdrawals').where('status', '==', 'rejected').get();
      wthSnaps.docs.forEach((d) => {
        const wth = d.data();
        const wthId = d.id;
        const wthUserId = (wth.userId || wth.uid || '').trim();
        const wthEmail = (wth.userEmail || wth.email || '').toLowerCase().trim();
        const wthCode = (wth.userCode || '').trim();

        const isMatch = (
          (rawUserId && wthUserId === rawUserId) ||
          (canonicalUid && wthUserId === canonicalUid) ||
          (cleanEmail && wthEmail === cleanEmail) ||
          (candidateDocIds.has(wthUserId)) ||
          (resolvedUserCode && wthCode === resolvedUserCode)
        );

        if (isMatch) {
          const amt = Number(wth.amount) || 0;
          if (!refundedWithdrawalIds.has(wthId)) {
            refundedWithdrawalIds.add(wthId);
            unrefundedRejectedWithdrawalAmount += amt;
            newlyRefundedCount++;
          }
        }
      });
    } catch (wthErr) {
      console.warn('Silent notice querying withdrawals:', wthErr.message);
    }

    // Compute final authoritative balance
    const finalBalance = Math.max(0, Math.round(currentBalance + uncreditedApprovedDepositAmount + unrefundedRejectedWithdrawalAmount));
    const finalSpinCredits = Math.max(0, Math.round(currentSpinCredits + uncreditedBonusSpins));

    const needsWrite = (
      newlyCreditedCount > 0 ||
      newlyRefundedCount > 0 ||
      docSnapshots.some((s) => s.data?.balance !== finalBalance)
    );

    if (needsWrite) {
      // Write authoritative balance ONLY to the single canonical document
      const updatePayload = {
        balance: finalBalance,
        bonusBalance: currentBonusBalance,
        spinCredits: finalSpinCredits,
        creditedDepositIds: Array.from(creditedDepositIds),
        refundedWithdrawalIds: Array.from(refundedWithdrawalIds),
        linkedDocIds: [canonicalUid],
        canonicalUid: canonicalUid,
        lastWalletSync: new Date().toISOString(),
      };

      if (cleanEmail) updatePayload.email = cleanEmail;
      if (resolvedName && resolvedName !== 'Player') updatePayload.name = resolvedName;
      if (resolvedAvatar) updatePayload.avatarUrl = resolvedAvatar;
      if (resolvedVipLevel) updatePayload.vipLevel = resolvedVipLevel;
      if (resolvedVipPoints > 0) updatePayload.vipPoints = resolvedVipPoints;

      await db.collection('users').doc(canonicalUid).set(updatePayload, { merge: true }).catch((err) => {
        console.warn(`Could not sync canonical doc ${canonicalUid}:`, err.message);
      });

      // Also persist to indestructible user_vault so data can NEVER be lost
      if (cleanEmail) {
        const vKey = cleanEmail.replace(/[^a-zA-Z0-9]/g, '_');
        db.collection('user_vault').doc(vKey).set({
          email: cleanEmail,
          canonicalUid: canonicalUid,
          lockedBalance: finalBalance,
          lockedBonusBalance: currentBonusBalance,
          lockedVipLevel: resolvedVipLevel,
          lockedVipPoints: resolvedVipPoints,
          name: resolvedName,
          avatarUrl: resolvedAvatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150',
          lastAudit: Date.now(),
          protectionStatus: 'PERMANENTLY_SEALED'
        }, { merge: true }).catch(() => {});
      }

      // Clean up phantom alias docs, but NEVER delete authentic Auth UIDs; sync them instead!
      for (const docId of Array.from(candidateDocIds)) {
        if (docId !== canonicalUid) {
          if (docId.startsWith('user_') || docId.startsWith('BG-') || docId.startsWith('demo_')) {
            db.collection('users').doc(docId).delete().catch(() => {});
          } else {
            db.collection('users').doc(docId).set(updatePayload, { merge: true }).catch(() => {});
          }
        }
      }
    }

    return res.status(200).json({
      success: true,
      canonicalUid,
      balance: finalBalance,
      bonusBalance: currentBonusBalance,
      spinCredits: finalSpinCredits,
      creditedDepositIds: Array.from(creditedDepositIds),
      refundedWithdrawalIds: Array.from(refundedWithdrawalIds),
      newlyCreditedCount,
      newlyCreditedAmount: uncreditedApprovedDepositAmount,
      newlyRefundedCount,
      newlyRefundedAmount: unrefundedRejectedWithdrawalAmount,
      newlyCreditedDeposits: newlyCreditedDepositDetails,
      serverTimestamp: Date.now()
    });
  } catch (err) {
    console.error('⚠️ sync-user-wallet error:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Internal error syncing wallet',
    });
  }
}
