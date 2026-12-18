import { initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: 'AIzaSyBHBCi5l1Ir8aAT6H6O4b0xN2CZxlXmu80',
  authDomain: 'travel-route-optimizer-4f4af.firebaseapp.com',
  projectId: 'travel-route-optimizer-4f4af',
  storageBucket: 'travel-route-optimizer-4f4af.firebasestorage.app',
  messagingSenderId: '101260173980',
  appId: '1:101260173980:web:70ccb6a7222fd97ad94359',
  measurementId: 'G-ML3Z5YQCCV',
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);