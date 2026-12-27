import { useState } from 'react';
import {
  mergeImportedLibrary,
  parseBatchOwnedInput,
  parseSteamProfileInput,
  type ImportedGameEntry,
  type ImportedLibraryState,
} from '../lib/steamInventory';

interface InventoryImportPanelProps {
  library: ImportedLibraryState | null;
  onSaveLibrary: (next: ImportedLibraryState) => void;
  onRemoveImportedGame: (appId: number) => void;
  onClearLibrary: () => void;
  onNavigate: (path: string) => void;
}

export function InventoryImportPanel({
  library,
  onSaveLibrary,
  onRemoveImportedGame,
  onClearLibrary,
  onNavigate,
}: InventoryImportPanelProps) {
  const [profileInput, setProfileInput] = useState('');
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);

  const [batchText, setBatchText] = useState('');
  const [batchMsg, setBatchMsg] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);

  const handleProfileLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseSteamProfileInput(profileInput);
    if (parsed.kind === 'invalid') {
      setProfileMsg({ kind: 'warn', text: parsed.reason });
      return;
    }
    setProfileLoading(true);
    setProfileMsg(null);
    try {
      const res = await fetch(`/api/inventory?input=${encodeURIComponent(profileInput.trim())}`);
      const json = (await res.json()) as {
        status?: string;
        steamId64?: string;
        vanity?: string;
        games?: ImportedGameEntry[];
        message?: string;
        dlcLimitationNote?: string;
      };
      if (json.status === 'ok' && Array.isArray(json.games)) {
        const merged = mergeImportedLibrary(library, json.games, {
          source: 'steam_api',
          steamId64: json.steamId64,
          vanity: json.vanity,
        });
        onSaveLibrary(merged);
        setProfileMsg({
          kind: 'info',
          text: `已导入 ${json.games.length} 款公开游戏（共保留 ${merged.games.length} 款）。${json.dlcLimitationNote ?? 'DLC 无法通过公开接口自动确认，已标为「未知」待手动确认。'}`,
        });
      } else {
        setProfileMsg({
          kind: json.status === 'missing_api_key' ? 'info' : 'warn',
          text: json.message || '暂未能获取公开库存，请改用下方批量导入。',
        });
      }
    } catch {
      setProfileMsg({
        kind: 'warn',
        text: '网络或接口暂不可用，请稍后重试或改用下方零密钥批量导入。',
      });
    } finally {
      setProfileLoading(false);
    }
  };

  const handleBatchImport = (e: React.FormEvent) => {
    e.preventDefault();
    const res = parseBatchOwnedInput(batchText);
    if (res.error) {
      setBatchMsg({ kind: 'warn', text: res.error });
      return;
    }
    const merged = mergeImportedLibrary(library, res.games, { source: 'batch' });
    onSaveLibrary(merged);
    const notes: string[] = [`已导入 ${res.games.length} 款游戏（本地库共 ${merged.games.length} 款）`];
    if (res.rejectedCount > 0) notes.push(`跳过 ${res.rejectedCount} 项无效值`);
    if (res.truncated) notes.push('已按上限 5,000 款截断');
    notes.push('DLC 默认标记为「未知」，不会假设未购买');
    setBatchMsg({ kind: 'info', text: notes.join('；') + '。' });
    setBatchText('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      <div>
        <h2 className="display-md" style={{ marginBottom: '8px' }}>
          Steam 库存导入（本地保存）
        </h2>
        <p className="caption-md" style={{ color: 'var(--color-body-light)', margin: 0 }}>
          无需 Steam 密码、Cookie 或登录令牌。所有导入结果仅存储在当前浏览器中；由于 Steam 公开接口不返回 DLC 所有权，未确认的 DLC 一律标记为「未知」，由你手动确认。
        </p>
      </div>

      <div className="inventory-grid">
        <form onSubmit={handleProfileLookup} className="product-card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <h3 className="heading-md">方式一：SteamID64 / 个人资料链接</h3>
          <p className="caption-sm" style={{ color: 'var(--color-mute-light)', margin: 0 }}>
            仅在个人资料「游戏详情」公开且服务端已配置 Web API 密钥时可在线读取本体列表。
          </p>
          <label className="sr-only" htmlFor="steam-profile-input">
            SteamID64 或个人资料链接
          </label>
          <input
            id="steam-profile-input"
            type="text"
            className="text-input"
            placeholder="如 76561198000000000 或 steamcommunity.com/id/..."
            value={profileInput}
            onChange={(e) => setProfileInput(e.target.value)}
            autoComplete="off"
          />
          <div>
            <button
              type="submit"
              className="btn btn-primary btn-compact"
              disabled={profileLoading}
            >
              {profileLoading ? '查询中…' : '导入公开库存'}
            </button>
          </div>
          {profileMsg && (
            <div className={profileMsg.kind === 'warn' ? 'notice-warn' : 'notice-bar'} role="status">
              {profileMsg.text}
            </div>
          )}
        </form>

        <form onSubmit={handleBatchImport} className="product-card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <h3 className="heading-md">方式二：批量 AppID / JSON 导入（零密钥）</h3>
          <p className="caption-sm" style={{ color: 'var(--color-mute-light)', margin: 0 }}>
            支持粘贴逗号/换行分隔的 AppID、商店链接、CSV 或 GetOwnedGames JSON（纯浏览器本地解析）。
          </p>
          <label className="sr-only" htmlFor="steam-batch-input">
            批量 AppID 或 JSON 内容
          </label>
          <textarea
            id="steam-batch-input"
            className="text-input"
            rows={4}
            style={{ height: 'auto', minHeight: '96px', resize: 'vertical' }}
            placeholder={'2050650\n1196590, 1091500\n或 {"response":{"games":[{"appid":412020,"name":"Metro Exodus"}]}}'}
            value={batchText}
            onChange={(e) => setBatchText(e.target.value)}
          />
          <div>
            <button type="submit" className="btn btn-primary btn-compact">
              解析并保存到本机
            </button>
          </div>
          {batchMsg && (
            <div className={batchMsg.kind === 'warn' ? 'notice-warn' : 'notice-bar'} role="status">
              {batchMsg.text}
            </div>
          )}
        </form>
      </div>

      {library && library.games.length > 0 && (
        <div className="product-card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
            <div>
              <h3 className="heading-md">
                已导入库存（{library.games.length} 款游戏）
              </h3>
              <p className="caption-sm" style={{ color: 'var(--color-mute-light)', margin: '4px 0 0' }}>
                来源：{library.source === 'steam_api' ? 'Steam 公开接口' : '本机批量导入'}
                {library.steamId64 ? ` · SteamID64 ${library.steamId64}` : ''}
                {library.importedAt ? ` · ${library.importedAt.slice(0, 10)}` : ''}
                {' · '}DLC 默认标为「未知」，进入游戏页可逐项确认。
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary-light btn-compact"
              onClick={onClearLibrary}
            >
              清空导入库存
            </button>
          </div>

          <div style={{ borderTop: '1px solid var(--color-hairline-light)', maxHeight: '280px', overflowY: 'auto' }}>
            {library.games.slice(0, 50).map((g) => (
              <div key={g.appId} className="support-row">
                <a
                  href={`/game/${g.appId}/`}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate(`/game/${g.appId}/`);
                  }}
                  style={{ fontWeight: 500, color: 'var(--color-ink)' }}
                >
                  {g.name || `Steam 游戏 ${g.appId}`}{' '}
                  <span className="caption-sm" style={{ color: 'var(--color-mute-light)' }}>
                    (AppID {g.appId})
                  </span>
                </a>
                <button
                  type="button"
                  className="btn btn-secondary-light btn-compact"
                  onClick={() => onRemoveImportedGame(g.appId)}
                >
                  移除
                </button>
              </div>
            ))}
          </div>
          {library.games.length > 50 && (
            <p className="caption-sm" style={{ color: 'var(--color-mute-light)', margin: 0 }}>
              仅预览前 50 款；全部 {library.games.length} 款已保存在本机，打开对应游戏页会自动识别已拥有本体。
            </p>
          )}
        </div>
      )}
    </div>
  );
}
