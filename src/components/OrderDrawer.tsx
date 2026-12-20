import React from 'react';
import { QuickAdminOrderModal } from './QuickAdminOrderModal';

interface OrderDrawerProps {
  open: boolean;
  onClose: () => void;
}

/**
 * כפתור "+ הזמנה חדשה" המאוחד מכל מסך במערכת — פותח את מודאל ההזמנה המאוחד
 * הכולל את כל סוגי התמחור (פרטי/מוקדמת/דוכן, ספק, מסובסד, מכירה מיוחדת),
 * פענוח וואטסאפ ו-"שמור ועבור להזמנה הבאה".
 */
export function OrderDrawer({ open, onClose }: OrderDrawerProps) {
  return <QuickAdminOrderModal open={open} onClose={onClose} />;
}
