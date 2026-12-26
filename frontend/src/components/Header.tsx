import { useEffect, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { AnimatePresence, motion, useMotionValueEvent, useScroll } from 'framer-motion';
import { useAtomValue } from 'jotai';
import { Menu, X } from 'lucide-react';
import { SearchBar } from './SearchBar';
import { UserMenu } from './UserMenu';
import { NotificationBellResponsive } from './notification/NotificationBellResponsive';
import { useAuth } from '@/hooks/useAuth';
import { useSearchContext } from '@/hooks/useSearchContext';
import { buttonTap } from '@/lib/motion';
import { preloadRoute } from '@/routes';
import { headerLightTextAtom, headerTransparentAtom } from '@/atoms/header';

const baseNavItems = [
  { to: '/ncm', label: '音乐获取', requireLogin: true },
  { to: '/ranking', label: '排行榜', requireLogin: false },
  { to: '/daily', label: '每日推荐', requireLogin: false },
  { to: '/creator', label: '创作中心', requireLogin: true },
];

const docsNavItem = { to: '/docs', label: '文档', requireLogin: false };

export function Header() {
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const { scrollY } = useScroll();
  // 叠层页面（如个人主页）在顶部时顶栏完全透明，滚过横幅后恢复毛玻璃
  const transparent = useAtomValue(headerTransparentAtom);
  // 叠层内容是图片时文字转白（兜底渐变仍用主题色）
  const lightText = useAtomValue(headerLightTextAtom);
  const { query, loading, setQuery, submit, hasQuery } = useSearchContext();
  const { user, openLogin } = useAuth();
  const navItems =
    user?.isReviewer || user?.isAdmin
      ? [
          ...baseNavItems,
          {
            to: '/review',
            label: user.isReviewer ? '审核中心' : '管理中心',
            requireLogin: true,
          },
          docsNavItem,
        ]
      : [...baseNavItems, docsNavItem];

  useMotionValueEvent(scrollY, 'change', (latest) => {
    setScrolled(latest > 8);
  });

  // 浏览器返回/前进不经过任何 onClick：在 popstate 里同步回顶
  useEffect(() => {
    const onPop = () => window.scrollTo(0, 0);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const [headerHighZ, setHeaderHighZ] = useState(!hasQuery);
  useEffect(() => {
    if (hasQuery) {
      setHeaderHighZ(false);
      return;
    }
    const t = setTimeout(() => setHeaderHighZ(true), 500);
    return () => clearTimeout(t);
  }, [hasQuery]);

  // 压在图片上时文字转白并加投影，退出叠层后恢复主题色
  const overlayDrop = lightText ? 'drop-shadow-[0_1px_3px_rgba(0,0,0,0.45)]' : '';

  return (
    <motion.header
      initial={{ y: -80, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }}
      className={`sticky top-0 transition-[background-color,box-shadow] duration-300 ${
        transparent ? '' : 'backdrop-blur-xl'
      } ${headerHighZ ? 'z-[110]' : 'z-50'}`}
      style={{
        backgroundColor: transparent
          ? 'transparent'
          : scrolled
            ? 'var(--amll-header-bg-scrolled)'
            : 'var(--amll-header-bg)',
        boxShadow: transparent || !scrolled ? 'none' : '0 1px 0 0 var(--amll-line)',
      }}
    >
      <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between px-6 md:grid md:grid-cols-[1fr_auto_1fr] md:gap-4">
        {/* 左侧：logo + 搜索框槽位 */}
        <div className="flex min-w-0 items-center gap-3">
          <Link
            to="/"
            onClick={() => {
              window.scrollTo(0, 0);
              setQuery('');
            }}
            className="relative flex shrink-0 items-center gap-2"
          >
            <img
              src="/logo.png"
              alt="AMLL-Hub"
              width={32}
              height={32}
              className="h-8 w-8 shrink-0 rounded-md object-contain"
            />
            <span
              className={`text-lg font-bold tracking-tight ${lightText ? 'text-white' : ''} ${overlayDrop}`}
            >
              AMLL Hub
            </span>
            <span
              className={`absolute inset-x-0 top-full mt-0.5 whitespace-nowrap text-center text-[11px] leading-none ${
                lightText ? 'text-white/70' : 'text-ink-3'
              } ${overlayDrop}`}
            >
              测试版本，不代表最终品质
            </span>
          </Link>

          {/* 搜索框槽位 */}
          <AnimatePresence mode="popLayout">
            {hasQuery && (
              <motion.div
                key="searchbar"
                layoutId="searchbar"
                className="relative z-[100] min-w-0"
                style={{ width: 460, maxWidth: '100%' }}
                transition={{ duration: 0.45, ease: [0.2, 0.8, 0.2, 1] }}
                exit={{ opacity: 0, transition: { duration: 0.2 } }}
              >
                <SearchBar
                  query={query}
                  loading={loading}
                  onQueryChange={setQuery}
                  onSubmit={submit}
                  compact
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* 导航：shrink-0 + nowrap，保证标签始终单行不折行 */}
        <motion.nav
          layout={!scrolled}
          layoutDependency={hasQuery}
          transition={{ layout: { duration: 0.45, ease: [0.2, 0.8, 0.2, 1] } }}
          className="hidden shrink-0 items-center gap-5 md:flex xl:gap-8"
        >
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onMouseEnter={() => preloadRoute(item.to)}
              onFocus={() => preloadRoute(item.to)}
              onClick={(e) => {
                if (item.requireLogin && !user) {
                  e.preventDefault();
                  openLogin(item.to);
                  return;
                }
                window.scrollTo(0, 0);
              }}
              className="block shrink-0 whitespace-nowrap"
            >
              {({ isActive }) => (
                <div className="relative py-2">
                  <span
                    className={`whitespace-nowrap text-sm font-medium transition-colors ${overlayDrop} ${
                      isActive
                        ? lightText
                          ? 'text-white'
                          : 'text-primary'
                        : lightText
                          ? 'text-white/85 hover:text-white'
                          : 'text-ink-2 hover:text-primary'
                    }`}
                  >
                    {item.label}
                  </span>
                  {isActive && (
                    <motion.span
                      layoutId="nav-indicator"
                      className={`absolute inset-x-0 -bottom-0.5 h-0.5 rounded-full ${
                        lightText ? 'bg-white' : 'bg-primary'
                      }`}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{
                        layout: { type: 'spring', stiffness: 380, damping: 30 },
                        opacity: { duration: 0.2 },
                      }}
                    />
                  )}
                </div>
              )}
            </NavLink>
          ))}
        </motion.nav>

        <motion.div
          layout={!scrolled}
          layoutDependency={hasQuery}
          transition={{ layout: { duration: 0.45, ease: [0.2, 0.8, 0.2, 1] } }}
          className="flex shrink-0 items-center justify-self-end gap-3"
        >
          {user && (
            <NotificationBellResponsive className={lightText ? `text-white ${overlayDrop}` : ''} />
          )}
          {user ? (
            <UserMenu />
          ) : (
            <motion.button
              type="button"
              onClick={() => openLogin()}
              {...buttonTap}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground transition-colors hover:bg-primary-hover"
            >
              登录
            </motion.button>
          )}

          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className={`flex h-9 w-9 items-center justify-center rounded-md md:hidden ${
              lightText
                ? `text-white hover:bg-white/15 ${overlayDrop}`
                : 'text-ink-2 hover:bg-surface-2'
            }`}
            aria-label="菜单"
            aria-expanded={menuOpen}
            aria-controls="header-mobile-nav"
          >
            {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </motion.div>
      </div>

      <AnimatePresence initial={false}>
        {menuOpen && (
          <motion.nav
            id="header-mobile-nav"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: [0.2, 0.8, 0.2, 1] }}
            className={`overflow-hidden border-t border-line md:hidden ${
              transparent ? 'bg-card/95 backdrop-blur-xl' : ''
            }`}
          >
            <div className="flex flex-col gap-1 px-6 py-3">
              {navItems.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={(e) => {
                    setMenuOpen(false);
                    if (item.requireLogin && !user) {
                      e.preventDefault();
                      openLogin(item.to);
                      return;
                    }
                    window.scrollTo(0, 0);
                  }}
                  className="rounded-md px-3 py-2 text-sm text-ink-2 transition-colors hover:bg-surface-2 hover:text-primary"
                >
                  {item.label}
                </Link>
              ))}
            </div>
          </motion.nav>
        )}
      </AnimatePresence>
    </motion.header>
  );
}
