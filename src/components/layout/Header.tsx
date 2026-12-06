'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { useActiveStore } from '@/lib/hooks/useActiveStore';
import { displayDate } from '@/lib/dates';
import styles from './Header.module.css';

const TITLES: Record<string, string> = {
  '/store': 'Tonight',
  '/store/count': 'Stock',
  '/store/deliveries': 'Stock',
  '/store/wastage': 'Stock',
  '/store/cash-tally': 'Cash',
  '/store/upload': 'Upload Rista Files',
  '/store/eod-report': 'Day Summary',
  '/super-admin': 'All Stores',
  '/super-admin/live-audit': 'Live Store Audit',
  '/super-admin/stock-report': 'Stock Report',
  '/super-admin/items': 'Items',
  '/super-admin/flavours': 'Ice Cream Flavours',
  '/super-admin/users': 'Staff & Logins',
  '/analytics/sales': 'Sales',
  '/analytics/trends': 'Sales Trends',
};

// Pages where the store selector doesn't apply
const NO_STORE_PICKER = ['/super-admin', '/super-admin/items', '/super-admin/users',
  '/super-admin/flavours', '/analytics/sales', '/analytics/trends'];

export function Header() {
  const pathname = usePathname();
  const { profile, stores, store, selectStore } = useActiveStore();

  const showPicker = !NO_STORE_PICKER.includes(pathname);
  const singleStore = stores.length <= 1;
  const pageTitle = pathname === '/super-admin/users' && profile?.role === 'admin'
    ? 'Staff'
    : TITLES[pathname] || 'BRP Operations';

  return (
    <header className={styles.header}>
      <div className={styles.leftSection}>
        <button
          className={styles.menuButton}
          aria-label="Open menu"
          onClick={() => window.dispatchEvent(new Event('toggleSidebar'))}
        >
          ☰
        </button>
        <h2 className={styles.pageTitle}>{pageTitle}</h2>
      </div>

      <div className={styles.rightSection}>
        <span className={styles.currentDate}>{displayDate()}</span>
        {showPicker && store && (
          singleStore ? (
            <span className={styles.storeName}>🏬 {store.name}</span>
          ) : (
            <select
              className={styles.storeSelector}
              value={store.id}
              onChange={e => selectStore(e.target.value)}
              aria-label="Store"
            >
              {stores.map(s => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          )
        )}
      </div>
    </header>
  );
}
