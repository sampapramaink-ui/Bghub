import { initializeApp } from 'firebase/app';
import { initializeFirestore, getDocs, collection, memoryLocalCache } from 'firebase/firestore';
import * as fs from 'fs';

const config = JSON.parse(fs.readFileSync('./firebase-applet-config.json', 'utf8'));
const app = initializeApp(config);
const db = initializeFirestore(app, {
  localCache: memoryLocalCache(),
  experimentalAutoDetectLongPolling: true,
}, config.firestoreDatabaseId);

async function inspect() {
  console.log('--- INSPECTING FIRESTORE USERS ---');
  const snap = await getDocs(collection(db, 'users'));
  console.log(`Total user docs: ${snap.size}`);
  snap.forEach(d => {
    const data = d.data();
    console.log(`Doc [${d.id}]: email="${data.email}", name="${data.name}", balance=${data.balance}, bonus=${data.bonusBalance}, vip=${data.vipLevel}, points=${data.vipPoints}, avatar="${(data.avatarUrl || '').slice(0, 40)}..."`);
  });

  console.log('\n--- INSPECTING TRANSACTIONS ---');
  const txSnap = await getDocs(collection(db, 'transactions'));
  console.log(`Total transactions: ${txSnap.size}`);
  const txMap: Record<string, { totalDeposit: number; totalWon: number; totalWithdrawal: number; count: number; email?: string }> = {};
  txSnap.forEach(d => {
    const data = d.data();
    const uId = data.userId || 'unknown';
    if (!txMap[uId]) txMap[uId] = { totalDeposit: 0, totalWon: 0, totalWithdrawal: 0, count: 0, email: data.userEmail };
    txMap[uId].count++;
    if (data.type === 'deposit') txMap[uId].totalDeposit += (data.amount || 0);
    if (data.type === 'win') txMap[uId].totalWon += (data.amount || 0);
    if (data.type === 'withdrawal') txMap[uId].totalWithdrawal += (data.amount || 0);
  });
  console.log('Transaction Summary per User:', JSON.stringify(txMap, null, 2));

  console.log('\n--- INSPECTING DEPOSITS ---');
  const depSnap = await getDocs(collection(db, 'deposits'));
  console.log(`Total deposits: ${depSnap.size}`);
  depSnap.forEach(d => {
    const data = d.data();
    console.log(`Deposit [${d.id}]: user="${data.userId || data.userEmail}", amount=${data.amount}, status=${data.status}`);
  });
}

inspect().then(() => {
  console.log('Done inspecting.');
  process.exit(0);
}).catch(err => {
  console.error(err);
  process.exit(1);
});
