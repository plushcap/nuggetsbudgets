import React from 'react';
import { Link } from 'react-router-dom';
import { Button, DropdownMenu, Flex, IconButton, Text } from '@radix-ui/themes';
import { CircleHelp, Ellipsis, LogOut, Moon, Settings, Sun, User } from 'lucide-react';
import type { MemberRole, OrganizationSummary } from '@nuggets/shared';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { profileImageUrl } from '../../utils/profileImage';
import { personInitials, personName } from '../../utils/personName';

interface Roles {
  isDeploymentAdmin?: boolean;
  orgRole?: MemberRole | null;
  tenantRole?: MemberRole | null;
  organizations?: OrganizationSummary[];
}

/**
 * What someone is here, as the sidebar says under their name: the widest thing they
 * administer (the deployment, the active ledger's organization or one they belong to, the
 * active ledger), else a member.
 */
export function roleLabel({ isDeploymentAdmin, orgRole, tenantRole, organizations }: Roles): string {
  if (isDeploymentAdmin) return 'Deployment admin';
  if (orgRole === 'admin') return 'Organization admin';
  if (tenantRole === 'admin') return 'Ledger admin';
  if (!tenantRole && organizations?.some((org) => org.role === 'admin')) return 'Organization admin';
  return 'Member';
}

/** The person's picture, or their initials on gold. */
const Avatar: React.FC = () => {
  const { user } = useAuth();
  const image = profileImageUrl(user?.profile_image);
  return (
    <span className="shell-avatar" aria-hidden="true">
      {image ? <img src={image} alt="" /> : personInitials(user ?? {}, 'U')}
    </span>
  );
};

/**
 * The person signed in, and their menu: Profile, Help and Sign out. In the sidebar it is the whole
 * footer row (picture, name, role and a "more" box); on a phone it is the picture in the top
 * bar, and its menu also has what the phone has no room for elsewhere: Settings and the
 * light/dark switch.
 */
const UserMenu: React.FC<{ variant: 'sidebar' | 'phone' }> = ({ variant }) => {
  const { user, logout, isDeploymentAdmin, orgRole, tenantRole, organizations } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const name = user ? personName(user, user.email) : 'User';
  const phone = variant === 'phone';

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {phone ? (
          <IconButton type="button" variant="ghost" radius="full" className="shell-avatar-button" aria-label="User menu">
            <Avatar />
          </IconButton>
        ) : (
          <Button type="button" variant="ghost" className="shell-user" aria-label="User menu">
            <Avatar />
            <span className="shell-user-text">
              <span className="shell-user-name">{name}</span>
              <span className="shell-user-role">{roleLabel({ isDeploymentAdmin, orgRole, tenantRole, organizations })}</span>
            </span>
            <span className="shell-user-more" aria-hidden="true">
              <Ellipsis size={16} />
            </span>
          </Button>
        )}
      </DropdownMenu.Trigger>

      <DropdownMenu.Content align={phone ? 'end' : 'start'} side={phone ? 'bottom' : 'top'}>
        <DropdownMenu.Label>
          <Flex direction="column">
            <Text size="2" weight="medium" color="gray" highContrast>
              {name}
            </Text>
            <Text size="1" color="gray">
              {user?.email}
            </Text>
          </Flex>
        </DropdownMenu.Label>

        <DropdownMenu.Item asChild>
          <Link to="/profile">
            <User size={16} />
            Profile
          </Link>
        </DropdownMenu.Item>

        <DropdownMenu.Item asChild>
          <Link to="/help">
            <CircleHelp size={16} />
            Help
          </Link>
        </DropdownMenu.Item>

        {phone && (
          <>
            <DropdownMenu.Item asChild>
              <Link to="/settings">
                <Settings size={16} />
                Settings
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item onClick={toggleTheme}>
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
              {theme === 'dark' ? 'Light mode' : 'Dark mode'}
            </DropdownMenu.Item>
          </>
        )}

        <DropdownMenu.Separator />

        <DropdownMenu.Item color="red" onClick={() => logout()}>
          <LogOut size={16} />
          Sign out
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
};

export default UserMenu;
