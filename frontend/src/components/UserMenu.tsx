import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAtom } from 'jotai';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  BadgeCheck,
  Bell,
  LogOut,
  Monitor,
  Moon,
  Package,
  Palette,
  Search,
  Sun,
  User,
  SquareUser,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import {
  AvatarLightningBadge,
  isStaffRole,
  roleLabelOf,
} from '@/components/user/UserIdentityBadge';
import { themeAtom, type ThemePreference } from '@/atoms/theme';
import { preloadRoute } from '@/routes';

/**
 * 用户头像下拉菜单（Radix DropdownMenu：悬停/点击展开、焦点管理、点击外部关闭）。
 * modal={false}：关闭默认的滚动锁定——modal 模式会隐藏滚动条，
 * 经典（非 overlay）滚动条消失时页面内容整体横移 ~15px。
 */
export function UserMenu() {
  const { user, logout } = useAuth();
  const [theme, setThemePreference] = useAtom(themeAtom);
  const [open, setOpen] = useState(false);
  const closeTimer = useRef(0);

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  // 悬停意图：指针进入触发器/菜单立即打开（并取消待执行的关闭）；
  // 离开后延迟 120ms 关闭——给"从头像移到菜单"的路径留缓冲
  const openNow = () => {
    window.clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const scheduleClose = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 120);
  };

  if (!user) return null;

  const initial = (user.displayName || user.name || '?').charAt(0).toUpperCase();

  // 点击先回顶再导航：searchbar 的 layoutId morph 按页面坐标测量
  const nav = () => window.scrollTo(0, 0);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger
        onMouseEnter={openNow}
        onMouseLeave={scheduleClose}
        className="relative flex h-9 w-9 items-center justify-center rounded-full outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring/50"
        aria-label="用户菜单"
      >
        <Avatar className="h-9 w-9">
          {user.avatar && <AvatarImage src={user.avatar} alt={user.displayName || user.name} />}
          <AvatarFallback>{initial}</AvatarFallback>
        </Avatar>
        {isStaffRole(user) ? (
          <AvatarLightningBadge label={roleLabelOf(user.isAdmin, user.isReviewer)} size={14} />
        ) : (
          <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-background bg-success" />
        )}
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        onMouseEnter={openNow}
        onMouseLeave={scheduleClose}
        className="z-[120] w-52 p-0"
      >
        {/* 用户信息 */}
        <div className="border-b border-line px-3 py-2.5">
          <p className="truncate text-sm font-medium text-foreground">
            {user.displayName || user.name}
          </p>
          {user.email && <p className="truncate text-xs text-ink-3">{user.email}</p>}
        </div>

        {/* 菜单项 */}
        <div className="py-1">
          <DropdownMenuItem asChild>
            <Link
              to={`/user/${encodeURIComponent(user.name)}`}
              onClick={nav}
              onMouseEnter={() => preloadRoute(`/user/${encodeURIComponent(user.name)}`)}
              className="cursor-pointer"
            >
              <SquareUser className="h-4 w-4" />
              我的主页
            </Link>
          </DropdownMenuItem>

          <DropdownMenuItem asChild>
            <Link
              to="/profile"
              onClick={nav}
              onMouseEnter={() => preloadRoute('/profile')}
              className="cursor-pointer"
            >
              <User className="h-4 w-4" />
              个人中心
            </Link>
          </DropdownMenuItem>

          <DropdownMenuItem asChild>
            <Link
              to="/lyrics-search"
              onClick={nav}
              onMouseEnter={() => preloadRoute('/lyrics-search')}
              className="cursor-pointer"
            >
              <Search className="h-4 w-4" />
              歌词搜索
            </Link>
          </DropdownMenuItem>

          {/* 主题二级菜单 */}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="cursor-pointer">
              <Palette className="h-4 w-4" />
              主题
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              className="z-[120] w-36"
              onMouseEnter={openNow}
              onMouseLeave={scheduleClose}
            >
              <DropdownMenuRadioGroup
                value={theme}
                onValueChange={(v) => setThemePreference(v as ThemePreference)}
              >
                <DropdownMenuRadioItem value="system" className="cursor-pointer">
                  <Monitor className="h-4 w-4" />
                  跟随系统
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="light" className="cursor-pointer">
                  <Sun className="h-4 w-4" />
                  浅色
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark" className="cursor-pointer">
                  <Moon className="h-4 w-4" />
                  深色
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>

          <DropdownMenuItem asChild>
            <Link
              to="/messages"
              onClick={nav}
              onMouseEnter={() => preloadRoute('/messages')}
              className="cursor-pointer"
            >
              <Bell className="h-4 w-4" />
              消息中心
            </Link>
          </DropdownMenuItem>

          <DropdownMenuItem asChild>
            <Link
              to="/ttml-ready"
              onClick={nav}
              onMouseEnter={() => preloadRoute('/ttml-ready')}
              className="cursor-pointer"
            >
              <BadgeCheck className="h-4 w-4" />
              AMLL TTML Ready
            </Link>
          </DropdownMenuItem>

          <DropdownMenuItem asChild>
            <Link
              to="/plugins"
              onClick={nav}
              onMouseEnter={() => preloadRoute('/plugins')}
              className="cursor-pointer"
            >
              <Package className="h-4 w-4" />
              插件商店
            </Link>
          </DropdownMenuItem>
        </div>
        <DropdownMenuSeparator className="mx-0" />
        <div className="py-1">
          <DropdownMenuItem className="cursor-pointer" onSelect={() => logout()}>
            <LogOut className="h-4 w-4" />
            退出登录
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
