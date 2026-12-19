'use client';

import { useEffect, useState } from 'react';

/**
 * Orders captured at checkout.
 *
 * Read straight from Payload's REST API: the Orders collection only returns
 * the signed-in customer's own orders, so there is nothing to filter here.
 * Pending orders (an abandoned or failed payment) are hidden — they were never
 * paid for, and there is nothing for the customer to act on.
 */
const VISIBLE_STATUSES = ['paid', 'refunded', 'cancelled'];

function statusBadge(order) {
  if (order.payment?.provider === 'test') {
    return { label: 'Test order', tone: 'badge-warning' };
  }
  if (order.status === 'refunded') {
    return { label: 'Refunded', tone: 'badge-muted' };
  }
  if (order.status === 'cancelled') {
    return { label: 'Cancelled', tone: 'badge-danger' };
  }

  switch (order.fulfillment?.status) {
    case 'delivered':
      return { label: 'Delivered', tone: 'badge-muted' };
    case 'shipped':
      return { label: 'Shipped', tone: 'badge-warning' };
    case 'submitted':
      return { label: 'Processing', tone: 'badge-warning' };
    default:
      return { label: 'Paid', tone: 'badge-success' };
  }
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function itemSummary(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  if (items.length === 0) return '';
  const first = `${items[0].qty}× ${items[0].name}`;
  return items.length > 1 ? `${first} +${items.length - 1} more` : first;
}

function OrderRow({ order }) {
  const badge = statusBadge(order);
  const trackingUrl = order.fulfillment?.trackingUrl;

  return (
    <div className="order-item">
      <div className="order-details">
        <span className="order-number">Order {order.orderNumber || `#${order.id}`}</span>
        <span className="order-date">Placed on {formatDate(order.createdAt)}</span>
        <span className="order-date" style={{ marginTop: '2px' }}>
          {itemSummary(order)}
        </span>
        {trackingUrl ? (
          <a
            className="order-date"
            href={trackingUrl}
            target="_blank"
            rel="noreferrer"
            style={{ textDecoration: 'underline' }}
          >
            Track shipment
          </a>
        ) : null}
      </div>
      <div className="order-meta">
        <span className={`badge ${badge.tone}`}>{badge.label}</span>
        <span className="order-total">${Number(order.total || 0).toFixed(2)}</span>
      </div>
    </div>
  );
}

export default function OrdersPage() {
  const [orders, setOrders] = useState([]);
  const [state, setState] = useState('loading'); // loading | ready | guest | error
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch('/api/orders?limit=50&sort=-createdAt&depth=0', {
          credentials: 'include',
          cache: 'no-store',
        });

        if (res.status === 401 || res.status === 403) {
          if (!cancelled) setState('guest');
          return;
        }

        if (!res.ok) throw new Error(`Could not load orders (HTTP ${res.status}).`);

        const data = await res.json();
        if (cancelled) return;

        setOrders(Array.isArray(data.docs) ? data.docs : []);
        setState('ready');
      } catch (err) {
        if (cancelled) return;
        setError(err.message || 'Could not load your orders.');
        setState('error');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const visible = orders.filter((order) => VISIBLE_STATUSES.includes(order.status));
  const currentOrders = visible.filter(
    (order) => order.status === 'paid' && order.fulfillment?.status !== 'delivered'
  );
  const pastOrders = visible.filter(
    (order) => !(order.status === 'paid' && order.fulfillment?.status !== 'delivered')
  );

  function emptyMessage(defaultText) {
    if (state === 'loading') return 'Loading your orders…';
    if (state === 'guest') return 'Sign in to see the orders placed with your account.';
    if (state === 'error') return error;
    return defaultText;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Panel 1: Current Orders */}
      <section id="current-orders" className="account-card">
        <div className="card-header">
          <h2>Current Orders</h2>
          <p>Track active in-transit and processing purchases.</p>
        </div>

        <div className="order-list">
          {currentOrders.length === 0 ? (
            <p style={{ color: '#9aa3b5', fontSize: '14px' }}>
              {emptyMessage('You have no active orders in progress.')}
            </p>
          ) : (
            currentOrders.map((order) => <OrderRow key={order.id} order={order} />)
          )}
        </div>
      </section>

      {/* Panel 2: Order History */}
      <section id="order-history" className="account-card">
        <div className="card-header">
          <h2>Order History</h2>
          <p>Review your completed and archived purchases.</p>
        </div>

        <div className="order-list">
          {pastOrders.length === 0 ? (
            <p style={{ color: '#9aa3b5', fontSize: '14px' }}>
              {emptyMessage("You haven't placed any past orders yet.")}
            </p>
          ) : (
            pastOrders.map((order) => <OrderRow key={order.id} order={order} />)
          )}
        </div>
      </section>
    </div>
  );
}
