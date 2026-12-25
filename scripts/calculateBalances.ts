import { initializeApp } from 'firebase/app';
import { initializeFirestore, getDocs, collection, memoryLocalCache } from 'firebase/firestore';
import * as fs from 'fs';

const config = JSON.parse(fs.readFileSync('./firebase-applet-config.json', 'utf8'));
const app = initializeApp(config);
const db = initializeFirestore(app, {
  localCache: memoryLocalCache(),
  experimentalAutoDetectLongPolling: true,
}, config.firestoreDatabaseId);

async function calculateBalances() {
  console.log('=== AUDITING ALL TRANSACTIONS FOR ALL USERS ===');
  const txSnap = await getDocs(collection(db, 'transactions'));
  const userLedger: Record<string, {
    email: string;
    name: string;
    mainBalance: number;
    bonusBalance: number;
    vipPoints: number;
    vipLevel: string;
    customAvatar?: string;
    txCount: number;
    history: any[];
  }> = {};

  txSnap.forEach(d => {
    const data = d.data();
    const email = (data.userEmail || '').toLowerCase().trim();
    const uId = data.userId;
    const key = email || uId || 'unknown';

    if (!userLedger[key]) {
      userLedger[key] = {
        email: email,
        name: data.userName || '',
        mainBalance: 0,
        bonusBalance: 0,
        vipPoints: 0,
        vipLevel: 'Bronze',
        txCount: 0,
        history: []
      };
    }

    const rec = userLedger[key];
    rec.txCount++;
    if (data.userName && data.userName !== 'Player' && !rec.name) rec.name = data.userName;

    const amt = typeof data.amount === 'number' ? data.amount : 0;
    const isBonus = data.walletType === 'bonus' || (data.description && data.description.includes('Bonus Wallet'));

    // Check VIP updates in transactions
    if (data.type === 'vip_bonus' || (data.description && data.description.includes('VIP Update'))) {
      const desc = data.description || '';
      if (desc.includes('Diamond')) rec.vipLevel = 'Diamond';
      else if (desc.includes('VIP Platinum') || desc.includes('Platinum')) rec.vipLevel = 'VIP Platinum';
      else if (desc.includes('Gold')) rec.vipLevel = 'Gold';
      else if (desc.includes('Silver')) rec.vipLevel = 'Silver';

      const matchPts = desc.match(/(\d+)\s*Pts/i);
      if (matchPts) {
        rec.vipPoints = Math.max(rec.vipPoints, parseInt(matchPts[1], 10));
      }
    }

    // Check VIP points from ticket purchases (+10000 VIP Pts)
    if (data.description && data.description.includes('VIP Pts')) {
      const matchPts = data.description.match(/\+(\d+)\s*VIP Pts/i);
      if (matchPts) {
        rec.vipPoints += parseInt(matchPts[1], 10);
      }
    }

    if (isBonus) {
      rec.bonusBalance += amt;
    } else {
      rec.mainBalance += amt;
    }

    rec.history.push({
      id: d.id,
      type: data.type,
      amount: amt,
      desc: data.description,
      date: data.date || data.createdAt
    });
  });

  for (const [key, val] of Object.entries(userLedger)) {
    console.log(`\nUser: ${key}`);
    console.log(`  Name: "${val.name}"`);
    console.log(`  Email: "${val.email}"`);
    console.log(`  Calculated Net Main Balance: ₹${val.mainBalance}`);
    console.log(`  Calculated Net Bonus Balance: ₹${val.bonusBalance}`);
    console.log(`  Calculated VIP Points: ${val.vipPoints}`);
    console.log(`  Calculated VIP Level: ${val.vipLevel}`);
    console.log(`  Total Transactions: ${val.txCount}`);
  }
}

calculateBalances().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
