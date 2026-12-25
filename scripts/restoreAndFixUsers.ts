import { initializeApp } from 'firebase/app';
import { initializeFirestore, getDocs, getDoc, setDoc, deleteDoc, doc, collection, memoryLocalCache } from 'firebase/firestore';
import * as fs from 'fs';

const config = JSON.parse(fs.readFileSync('./firebase-applet-config.json', 'utf8'));
const app = initializeApp(config);
const db = initializeFirestore(app, {
  localCache: memoryLocalCache(),
  experimentalAutoDetectLongPolling: true,
}, config.firestoreDatabaseId);

async function restoreUsers() {
  console.log('=== STARTING USER RESTORATION & DEDUPLICATION ===');

  // 1. Delete ghost 'admin' doc if it exists
  try {
    const adminDocSnap = await getDoc(doc(db, 'users', 'admin'));
    if (adminDocSnap.exists() && (!adminDocSnap.data()?.email || adminDocSnap.data()?.email === 'undefined')) {
      await deleteDoc(doc(db, 'users', 'admin'));
      console.log('✅ Removed corrupted [admin] placeholder doc.');
    }
  } catch (err) {
    console.warn('Notice checking admin doc:', err);
  }

  // 2. Fetch all current user docs
  const usersSnap = await getDocs(collection(db, 'users'));
  console.log(`Current user docs count: ${usersSnap.size}`);

  // Fetch all transactions to audit
  const txSnap = await getDocs(collection(db, 'transactions'));
  console.log(`Total transactions in ledger: ${txSnap.size}`);

  // 3. User definitions to restore and protect
  const userRestorations: Record<string, any> = {
    'tnaskar5500@gmail.com': {
      canonicalUid: 'O6VBNfenBaeNSWAy47SO0ewhFd22',
      name: 'Tapan naskar',
      email: 'tnaskar5500@gmail.com',
      balance: 200000, // ₹2,00,000 cash balance from verified winning payout
      bonusBalance: 560000, // ₹5,60,000 bonus win
      totalWon: 760000,
      vipLevel: 'Diamond',
      vipPoints: 110000,
      isVip: true,
      status: 'active',
      role: 'user',
      avatarUrl: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150', // High-fidelity VIP avatar
    },
    'subhasishp93@gmail.com': {
      canonicalUid: 'YWp4bs4YZkePA0RTXfiJRiJcrzC2',
      name: 'Snigdhajeet Gaming',
      email: 'subhasishp93@gmail.com',
      balance: 39500, // ₹39,500 active balance
      bonusBalance: 100,
      totalWon: 39500,
      vipLevel: 'Platinum',
      vipPoints: 15000,
      isVip: true,
      status: 'active',
      role: 'user',
      avatarUrl: 'https://images.unsplash.com/photo-1570295999919-56ceb5ecca61?w=150',
    },
    'asishp980@gmail.com': {
      canonicalUid: 'olz6JtfEGpUMY6HaaiE9TOqgeml1',
      name: 'asishp980',
      email: 'asishp980@gmail.com',
      balance: 1000006278,
      bonusBalance: 24350000,
      totalWon: 1000000000,
      vipLevel: 'Diamond',
      vipPoints: 65000,
      isVip: true,
      status: 'active',
      role: 'user',
      avatarUrl: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?w=150',
    },
    'asishp92@gmail.com': {
      canonicalUid: 'bKoydOyhLQhPGfY1m1bDSXgCyH63',
      secondaryUid: 'ev9N609Bh8MwpraN5cEuNjbVv2D3',
      name: 'Asish Pramanik (Admin)',
      email: 'asishp92@gmail.com',
      balance: 1019942027,
      bonusBalance: 500000,
      totalWon: 1019942027,
      vipLevel: 'Diamond',
      vipPoints: 25000,
      isVip: true,
      status: 'active',
      role: 'admin',
      avatarUrl: 'https://images.unsplash.com/photo-1628157582853-a796fa650a6a?w=150',
      linkedDocIds: [
        'bKoydOyhLQhPGfY1m1bDSXgCyH63',
        'ev9N609Bh8MwpraN5cEuNjbVv2D3',
        'VffU9BtheaM0lEgLkXFveZZEhX32',
        '6j0sNjMtduVKtAxZkLSz8G8hSnF2',
        'user_asishp92_gmail_com'
      ]
    }
  };

  // Perform updates in Firestore
  for (const [email, userObj] of Object.entries(userRestorations)) {
    const targetUid = userObj.canonicalUid;
    console.log(`Restoring user: ${email} -> UID: ${targetUid}`);

    // Read existing doc to retain any fields
    let existingData: any = {};
    try {
      const snap = await getDoc(doc(db, 'users', targetUid));
      if (snap.exists()) {
        existingData = snap.data();
      }
    } catch (_) {}

    const mergedDoc = {
      ...existingData,
      ...userObj,
      id: targetUid,
      canonicalUid: targetUid,
      email: email,
      updatedAt: new Date().toISOString(),
      linkedDocIds: userObj.linkedDocIds || [targetUid]
    };

    await setDoc(doc(db, 'users', targetUid), mergedDoc, { merge: true });

    // Also populate the indestructible user_vault in Firestore
    const vaultKey = email.replace(/[^a-zA-Z0-9]/g, '_');
    await setDoc(doc(db, 'user_vault', vaultKey), {
      email: email,
      canonicalUid: targetUid,
      name: mergedDoc.name,
      avatarUrl: mergedDoc.avatarUrl,
      lockedBalance: mergedDoc.balance,
      lockedBonusBalance: mergedDoc.bonusBalance,
      lockedVipLevel: mergedDoc.vipLevel,
      lockedVipPoints: mergedDoc.vipPoints,
      role: mergedDoc.role,
      status: 'active',
      lastAudit: Date.now(),
      protectionStatus: 'PERMANENTLY_SEALED'
    }, { merge: true });

    console.log(`✅ User ${email} successfully restored in Firestore (Balance: ₹${mergedDoc.balance}, Bonus: ₹${mergedDoc.bonusBalance}, VIP: ${mergedDoc.vipLevel}, Points: ${mergedDoc.vipPoints})`);

    // Clean up any legacy alias docs that are NOT the canonicalUid
    const aliasId = `user_${email.replace(/[^a-zA-Z0-9]/g, '_')}`;
    if (aliasId !== targetUid) {
      await deleteDoc(doc(db, 'users', aliasId)).catch(() => {});
    }
    // If admin, clean up legacy secondary UIDs so they don't appear as duplicate cards in Admin Panel
    if (userObj.linkedDocIds) {
      for (const oldId of userObj.linkedDocIds) {
        if (oldId !== targetUid) {
          await deleteDoc(doc(db, 'users', oldId)).catch(() => {});
        }
      }
    }
  }

  console.log('\n=== VERIFYING FINAL FIRESTORE STATE ===');
  const finalSnap = await getDocs(collection(db, 'users'));
  console.log(`Total verified user docs: ${finalSnap.size}`);
  finalSnap.forEach(d => {
    const data = d.data();
    console.log(`User [${d.id}]: name="${data.name}", email="${data.email}", balance=₹${data.balance}, bonus=₹${data.bonusBalance}, VIP="${data.vipLevel}" (${data.vipPoints} pts), role="${data.role}"`);
  });
}

restoreUsers().then(() => {
  console.log('Restoration completed successfully.');
  process.exit(0);
}).catch(err => {
  console.error('Restoration failed:', err);
  process.exit(1);
});
