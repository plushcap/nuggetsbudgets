import { Moon, Sun } from 'lucide-react';
import { Button, IconButton, Switch } from '@radix-ui/themes';
import { useTheme } from '../contexts/ThemeContext';

interface ThemeToggleProps {
  variant?: 'icon' | 'button' | 'switch';
  /** The icon button's Radix size (the header's other buttons choose it). */
  size?: '1' | '2' | '3';
  className?: string;
}

/**
 * Switches between light and dark. The icon button is the design's header button: the
 * secondary look (a bordered button on the surface's own fill), with the icon in its text
 * colour.
 */
export function ThemeToggle({ variant = 'icon', size = '2', className = '' }: ThemeToggleProps) {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';
  const label = `Switch to ${isDark ? 'light' : 'dark'} mode`;

  if (variant === 'icon') {
    return (
      <IconButton onClick={toggleTheme} variant="soft" color="gray" size={size} className={className} aria-label={label} title={label}>
        {isDark ? <Sun size={16} /> : <Moon size={16} />}
      </IconButton>
    );
  }

  if (variant === 'button') {
    return (
      <Button onClick={toggleTheme} variant="soft" color="gray" className={className} aria-label={label}>
        {isDark ? (
          <>
            <Sun size={16} />
            <span>Light Mode</span>
          </>
        ) : (
          <>
            <Moon size={16} />
            <span>Dark Mode</span>
          </>
        )}
      </Button>
    );
  }

  // Switch variant
  return <Switch checked={isDark} onCheckedChange={toggleTheme} className={className} aria-label={label} />;
}
