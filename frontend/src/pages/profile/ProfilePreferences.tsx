import { Image, Palette } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { SectionCard } from '@/components/profile/SectionCard';
import { AmllPreferencesCard } from '@/components/profile/AmllPreferencesCard';
import { BackgroundPanel } from '@/editor/components/Sidebar/BackgroundPanel';

/** 个性化：AMLL 歌词页样式 + 歌词编辑器背景 */
export function ProfilePreferences() {
  const { user } = useAuth();
  if (!user) return null;

  return (
    <div className="space-y-6">
      <SectionCard
        icon={<Palette />}
        title="AMLL 歌词页"
        description="调整歌词页的背景渲染与歌词排版，保存后打开歌词页即可生效"
      >
        <AmllPreferencesCard />
      </SectionCard>

      <SectionCard
        icon={<Image />}
        title="编辑器背景"
        description="歌词编辑器的自定义背景图与观感参数，随账号同步"
      >
        <BackgroundPanel />
      </SectionCard>
    </div>
  );
}
