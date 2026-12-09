import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NavbarNotificationCenter } from '@/features/notifications/NavbarNotificationCenter';
import {
  NotificationProvider,
  useNotifications,
} from '@/features/notifications/NotificationContext';

const Harness: React.FC = () => {
  const { notifySuccess, notifyError } = useNotifications();
  const [open, setOpen] = useState(false);

  return (
    <div>
      <NavbarNotificationCenter
        open={open}
        onToggle={() => setOpen((prev) => !prev)}
        onClose={() => setOpen(false)}
        pendingReviewsCount={0}
        recentActivity={[]}
      />
      <button type="button" onClick={() => notifySuccess('First notification saved.', 'Sharing')}>
        Trigger Success 1
      </button>
      <button type="button" onClick={() => notifyError('Second notification failed.', 'Profile')}>
        Trigger Error 2
      </button>
    </div>
  );
};

describe('NavbarNotificationCenter & NotificationProvider', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('replaces older toast with the latest one immediately while preserving full history in the bell dropdown', () => {
    vi.useFakeTimers();

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Harness />
        </NotificationProvider>
      </MemoryRouter>,
    );

    // 1. Trigger first success notification
    fireEvent.click(screen.getByRole('button', { name: 'Trigger Success 1' }));
    const toast1 = screen.getByTestId('navbar-notification-toast');
    expect(toast1).toHaveTextContent('First notification saved.');

    // 2. Trigger second notification immediately -> replaces first toast cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Trigger Error 2' }));
    const toasts = screen.getAllByTestId('navbar-notification-toast');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toHaveTextContent('Second notification failed.');
    expect(toasts[0]).not.toHaveTextContent('First notification saved.');

    // 3. Auto-dismisses the latest toast after 5 seconds
    act(() => {
      vi.advanceTimersByTime(5100);
    });
    expect(screen.queryByTestId('navbar-notification-toast')).toBeNull();

    // 4. Opening the bell dropdown shows BOTH notifications (newest first)
    fireEvent.click(screen.getByRole('button', { name: 'Recent activity and reviews' }));
    const panel = screen.getByTestId('navbar-notification-panel');
    expect(panel).toHaveTextContent('Second notification failed.');
    expect(panel).toHaveTextContent('First notification saved.');

    // 5. Clear all empties the dropdown
    fireEvent.click(screen.getByRole('button', { name: /Clear all/i }));
    expect(panel).toHaveTextContent(/No notifications yet/i);
  });

  it('hides floating toast and marks unread count read when opening the bell dropdown', () => {
    vi.useFakeTimers();

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Harness />
        </NotificationProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Success 1' }));
    expect(screen.getByLabelText('1 unread notifications')).toBeInTheDocument();
    expect(screen.getByTestId('navbar-notification-toast')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Recent activity and reviews' }));
    expect(screen.queryByTestId('navbar-notification-toast')).toBeNull();
    expect(screen.queryByLabelText('1 unread notifications')).toBeNull();
  });
});
