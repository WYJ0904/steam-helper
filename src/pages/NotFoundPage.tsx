import { buildSteamSearchUrl } from '../lib/steamUrl';

interface NotFoundPageProps {
  queryOrId?: string;
  onNavigate: (path: string) => void;
}

export function NotFoundPage({ queryOrId, onNavigate }: NotFoundPageProps) {
  const isUncataloged = Boolean(queryOrId);
  return (
    <section className="band-light" style={{ minHeight: '55vh', display: 'flex', alignItems: 'center' }}>
      <div className="container" style={{ maxWidth: '680px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
        <span className="tag tag-soft" style={{ width: 'fit-content' }}>
          {isUncataloged ? '暂未收录' : '404 · 页面不存在'}
        </span>
        <h1 className="display-lg">
          {isUncataloged
            ? `暂缺「${queryOrId}」的版本明细`
            : '没有找到这个页面'}
        </h1>
        <p className="body-md body-mute-light" style={{ margin: 0 }}>
          {isUncataloged
            ? '我们只收录经过核验的游戏与包含关系，不捏造未核实的数据。你可以直接到 Steam 商店搜索查看该游戏。'
            : '地址可能有误，或该游戏尚未加入已核实目录。'}
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
          <a
            href="/"
            className="btn btn-primary"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/');
            }}
          >
            返回首页搜索
          </a>
          <a
            href={isUncataloged ? buildSteamSearchUrl(queryOrId!) : 'https://store.steampowered.com/?l=schinese'}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-commerce"
          >
            {isUncataloged ? '去 Steam 搜索' : '前往 Steam 商店'}
          </a>
        </div>
      </div>
    </section>
  );
}
