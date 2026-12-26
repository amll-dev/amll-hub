import Editor, { loader } from '@monaco-editor/react';
import { Braces, CheckCircle2, Circle, Info, Key, Loader2, Send, Trash2, X } from 'lucide-react';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { toast } from 'sonner';
import { resolveApiUrl } from '@/lib/api';
import { getToken, SYNC_SECRET_KEY as BEARER_TOKEN_KEY } from '@/lib/auth';
import {
  formatEndpointPath,
  getApiDocEndpoint,
  initialPathParams,
  type ApiDocEndpoint,
} from '@/lib/apiDocs';
import { ApiTooltip } from './ApiTooltip';

if (typeof window !== 'undefined') {
  self.MonacoEnvironment = {
    getWorker(_WorkerId, label) {
      if (label === 'json') {
        return new jsonWorker();
      }
      return new editorWorker();
    },
  };

  Promise.all([
    import('monaco-editor/editor/editor.api.js'),
    // @ts-expect-error 该子路径没有类型声明，仅用于注册右键菜单功能
    import('monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js'),
    import('monaco-editor/languages/features/json/register.js'),
  ]).then(([monaco]) => {
    loader.config({ monaco });
  });
}

// resolveApiUrl('/') 在配置了 VITE_API_BASE 时返回 `${API_BASE}/`，未配置时返回 '/'；
// 去掉尾部斜杠后回落到当前站点 origin，避免丢失生产 API 地址
const API_BASE_URL =
  typeof window === 'undefined'
    ? ''
    : resolveApiUrl('/').replace(/\/+$/, '') || window.location.origin;

const DRAWER_WIDTH_KEY = 'amll_api_drawer_width';

function getInitialWidth(): number {
  if (typeof window !== 'undefined') {
    const w = localStorage.getItem(DRAWER_WIDTH_KEY);
    if (w) {
      const parsed = parseInt(w, 10);
      if (!Number.isNaN(parsed) && parsed >= 320 && parsed <= 1200) {
        return parsed;
      }
    }
  }
  return 400;
}

function getInitialToken(): string {
  if (typeof window !== 'undefined') {
    // 已保存的手动输入 token 优先，其次复用当前会话 JWT（仅在内存中，不回写 localStorage）
    return localStorage.getItem(BEARER_TOKEN_KEY) || getToken() || '';
  }
  return '';
}

if (typeof window !== 'undefined') {
  document.documentElement.style.setProperty('--api-drawer-width', `${getInitialWidth()}px`);
}

interface DynamicParam {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
}

interface ResponseState {
  loading: boolean;
  data: string | null;
  headers: string | null;
  status: number | null;
  time: number | null;
  size: number | null;
  error: string | null;
}

const EMPTY_RESPONSE: ResponseState = {
  loading: false,
  data: null,
  headers: null,
  status: null,
  time: null,
  size: null,
  error: null,
};

function createEmptyParam(): DynamicParam {
  return {
    id: crypto.randomUUID(),
    key: '',
    value: '',
    enabled: false,
  };
}

function initialParams(endpoint: ApiDocEndpoint): DynamicParam[] {
  const list: DynamicParam[] = (endpoint.params ?? []).map((p) => ({
    id: crypto.randomUUID(),
    key: p.name,
    value: '',
    enabled: true,
  }));
  list.push(createEmptyParam());
  return list;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || bytes === undefined) return '0 B';
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / k ** i).toFixed(1))} ${sizes[i]}`;
}

function formatTime(ms: number | null): string {
  if (ms === null || ms === undefined) return '0 ms';
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)} s`;
  }
  return `${ms} ms`;
}

function formatElapsedTime(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Monaco 主题色只接受 #RRGGBB，把计算后的 CSS 颜色统一转成十六进制 */
function toMonacoHex(value: string, fallback: string): string {
  const v = value.trim();
  if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    return (
      '#' +
      v
        .slice(1)
        .split('')
        .map((c) => c + c)
        .join('')
    );
  }
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v;
  if (/^#[0-9a-fA-F]{8}$/.test(v)) return v.slice(0, 7);
  const m = v.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (m) {
    const parts = [m[1], m[2], m[3]].map((n) =>
      Math.max(0, Math.min(255, Math.round(Number(n))))
        .toString(16)
        .padStart(2, '0')
    );
    return `#${parts.join('')}`;
  }
  return fallback;
}

function updateMonacoThemes(monacoInstance: typeof import('monaco-editor'), darkState: boolean) {
  const style = getComputedStyle(document.documentElement);
  const bgInlineCode = toMonacoHex(
    style.getPropertyValue('--amll-surface-2'),
    darkState ? '#232329' : '#f7f7f9'
  );
  const accentHex = toMonacoHex(
    style.getPropertyValue('--amll-primary'),
    darkState ? '#f0424f' : '#e0303f'
  ).slice(1);

  const mutedHex = darkState ? 'a1a1aa' : '71717a';
  const numberHex = darkState ? 'f472b6' : 'db2777';
  const stringHex = darkState ? 'fde047' : 'b45309';

  monacoInstance.editor.defineTheme('amll-theme-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'string.key.json', foreground: accentHex, fontStyle: 'bold' },
      { token: 'string.value.json', foreground: stringHex },
      { token: 'string', foreground: stringHex },
      { token: 'number', foreground: numberHex },
      { token: 'keyword', foreground: accentHex },
      { token: 'delimiter', foreground: mutedHex },
    ],
    colors: {
      'editor.background': bgInlineCode,
      'editorGutter.background': bgInlineCode,
      'editor.lineHighlightBackground': '#ffffff0d',
      'editorIndentGuide.background': '#ffffff15',
      'editorIndentGuide.activeBackground': '#ffffff30',
      'menu.background': bgInlineCode,
      'menu.foreground': '#e4e4e7',
      'menu.selectionBackground': '#ffffff1a',
      'menu.selectionForeground': '#ffffff',
      'menu.separatorBackground': '#ffffff20',
      'menu.border': '#ffffff20',
      'list.hoverBackground': '#ffffff1a',
      'list.hoverForeground': '#ffffff',
      'list.activeSelectionBackground': '#ffffff25',
      'list.activeSelectionForeground': '#ffffff',
      'list.focusBackground': '#ffffff1a',
    },
  });

  monacoInstance.editor.defineTheme('amll-theme-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'string.key.json', foreground: accentHex, fontStyle: 'bold' },
      { token: 'string.value.json', foreground: stringHex },
      { token: 'string', foreground: stringHex },
      { token: 'number', foreground: numberHex },
      { token: 'keyword', foreground: accentHex },
      { token: 'delimiter', foreground: mutedHex },
    ],
    colors: {
      'editor.background': bgInlineCode,
      'editorGutter.background': bgInlineCode,
      'editor.lineHighlightBackground': '#0000000a',
      'editorIndentGuide.background': '#00000015',
      'editorIndentGuide.activeBackground': '#00000030',
      'menu.background': bgInlineCode,
      'menu.foreground': '#18181b',
      'menu.selectionBackground': '#00000012',
      'menu.selectionForeground': '#18181b',
      'menu.separatorBackground': '#00000015',
      'menu.border': '#00000015',
      'list.hoverBackground': '#00000012',
      'list.hoverForeground': '#18181b',
      'list.activeSelectionBackground': '#00000018',
      'list.activeSelectionForeground': '#18181b',
      'list.focusBackground': '#00000012',
    },
  });

  monacoInstance.editor.setTheme(darkState ? 'amll-theme-dark' : 'amll-theme-light');
}

const EDITOR_OPTIONS = {
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  fontSize: 12,
  fontFamily:
    'var(--amll-font-mono), ui-monospace, "JetBrains Mono", Menlo, Monaco, Consolas, monospace',
  wordWrap: 'on' as const,
  automaticLayout: true,
  tabSize: 2,
  lineNumbersMinChars: 3,
  folding: true,
};

export interface ApiTesterProps {
  open: boolean;
  endpointId: string;
  /** 每次点击调试卡片递增，用于重置输入与响应 */
  session: number;
  onClose: () => void;
}

function ApiTesterDrawer({
  open,
  endpoint,
  session,
  onClose,
}: {
  open: boolean;
  endpoint: ApiDocEndpoint;
  session: number;
  onClose: () => void;
}) {
  const [requestUrl, setRequestUrl] = useState(
    () => `${API_BASE_URL}${formatEndpointPath(endpoint, initialPathParams(endpoint))}`
  );
  const [pathParamsState, setPathParamsState] = useState<Record<string, string>>(() =>
    initialPathParams(endpoint)
  );
  const [params, setParams] = useState<DynamicParam[]>(() => initialParams(endpoint));
  const [bodyText, setBodyText] = useState(() => endpoint.body?.template ?? '');
  const [response, setResponse] = useState<ResponseState>(EMPTY_RESPONSE);
  const [token, setToken] = useState(getInitialToken);
  const [activeTab, setActiveTab] = useState<'body' | 'headers'>('body');
  const [isDark, setIsDark] = useState(() =>
    typeof document === 'undefined' ? false : document.documentElement.classList.contains('dark')
  );
  const [drawerWidth, setDrawerWidth] = useState(getInitialWidth);
  const [dragging, setDragging] = useState(false);
  const [monacoRef, setMonacoRef] = useState<typeof import('monaco-editor') | null>(null);
  const [elapsedTime, setElapsedTime] = useState(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  // 主题变化同步（本站通过 html.dark 切换）
  useEffect(() => {
    const updateTheme = () => {
      setIsDark(document.documentElement.classList.contains('dark'));
    };
    updateTheme();
    const observer = new MutationObserver(updateTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (monacoRef) {
      requestAnimationFrame(() => {
        updateMonacoThemes(monacoRef, isDark);
      });
    }
  }, [isDark, monacoRef]);

  // 打开新的端点（或重复点击同一卡片）时重置全部输入与响应，并取消旧端点的在途请求
  useEffect(() => {
    requestSeqRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const nextPathParams = initialPathParams(endpoint);
    setPathParamsState(nextPathParams);
    setRequestUrl(`${API_BASE_URL}${formatEndpointPath(endpoint, nextPathParams)}`);
    setParams(initialParams(endpoint));
    setBodyText(endpoint.body?.template ?? '');
    setResponse(EMPTY_RESPONSE);
    setActiveTab('body');
  }, [endpoint, session]);

  // 路径参数变化时同步 URL
  useEffect(() => {
    setRequestUrl(`${API_BASE_URL}${formatEndpointPath(endpoint, pathParamsState)}`);
  }, [endpoint, pathParamsState]);

  // 只有用户手动输入的 token 才持久化，避免把当前登录态 JWT 写入 localStorage
  const handleTokenChange = (value: string) => {
    setToken(value);
    try {
      if (value.trim()) localStorage.setItem(BEARER_TOKEN_KEY, value);
      else localStorage.removeItem(BEARER_TOKEN_KEY);
    } catch {
      // 忽略存储异常
    }
  };

  useEffect(() => {
    document.documentElement.style.setProperty('--api-drawer-width', `${drawerWidth}px`);
  }, [drawerWidth]);

  useEffect(() => {
    document.body.classList.toggle('amll-api-drawer-dragging', dragging);
    return () => document.body.classList.remove('amll-api-drawer-dragging');
  }, [dragging]);

  useEffect(() => {
    if (!response.loading) return;
    const start = Date.now();
    setElapsedTime(0);
    const timer = setInterval(() => {
      setElapsedTime(Date.now() - start);
    }, 50);
    return () => clearInterval(timer);
  }, [response.loading]);

  const handleMouseDown = (e: ReactMouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = drawerWidth;

    setDragging(true);
    document.body.style.cursor = 'ew-resize';

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = startX - moveEvent.clientX;
      const maxWidth = Math.min(800, window.innerWidth * 0.8);
      const newWidth = Math.max(320, Math.min(maxWidth, startWidth + deltaX));
      setDrawerWidth(newWidth);
      localStorage.setItem(DRAWER_WIDTH_KEY, newWidth.toString());
    };

    const handleMouseUp = () => {
      setDragging(false);
      document.body.style.cursor = '';
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  };

  const updatePathParam = (name: string, val: string) => {
    setPathParamsState((prev) => ({ ...prev, [name]: val }));
  };

  const updateParam = (id: string, field: keyof DynamicParam, val: string | boolean) => {
    setParams((prev) => {
      const newParams = [...prev];
      const index = newParams.findIndex((p) => p.id === id);
      const current = index > -1 ? newParams[index] : undefined;
      if (current) {
        newParams[index] = { ...current, [field]: val };
        if (
          index === newParams.length - 1 &&
          (field === 'key' || field === 'value') &&
          val !== ''
        ) {
          newParams[index].enabled = true;
          newParams.push(createEmptyParam());
        }
      }
      return newParams;
    });
  };

  const removeParam = (id: string) => {
    setParams((prev) => {
      const newParams = prev.filter((p) => p.id !== id);
      const last = newParams[newParams.length - 1];
      if (newParams.length === 0 || (last && last.key !== '' && last.value !== '')) {
        newParams.push(createEmptyParam());
      }
      return newParams;
    });
  };

  const handleCancel = () => {
    requestSeqRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setResponse(EMPTY_RESPONSE);
  };

  const handleSend = async () => {
    if (/\{[a-zA-Z0-9_]+\}/.test(requestUrl)) {
      const missingMatches = requestUrl.match(/\{[a-zA-Z0-9_]+\}/g);
      const missingParams = missingMatches
        ? missingMatches.map((m) => m.slice(1, -1)).join(', ')
        : '';
      toast.warning(`请先填写路径参数 ${missingParams}`);
      return;
    }

    let url: URL;
    try {
      url = new URL(requestUrl);
    } catch {
      toast.error('无效的 URL 格式');
      return;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const reqId = ++requestSeqRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setResponse({
      loading: true,
      data: null,
      headers: null,
      status: null,
      time: null,
      size: null,
      error: null,
    });

    const startTime = performance.now();

    try {
      if (endpoint.method === 'GET') {
        for (const param of params) {
          if (param.enabled && param.key.trim() !== '') {
            url.searchParams.append(param.key.trim(), param.value);
          }
        }
      }

      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (endpoint.authRequired && token) {
        headers.Authorization = `Bearer ${token}`;
      }

      let requestBody: string | undefined;
      if (endpoint.body) {
        requestBody = bodyText;
        headers['Content-Type'] =
          endpoint.body.format === 'json' ? 'application/json' : 'text/plain; charset=utf-8';
      }

      const httpResponse = await fetch(url.toString(), {
        method: endpoint.method,
        headers,
        ...(requestBody !== undefined ? { body: requestBody } : {}),
        signal: controller.signal,
      });

      const endTime = performance.now();
      const duration = Math.round(endTime - startTime);

      const headersObj: Record<string, string> = {};
      httpResponse.headers.forEach((val, key) => {
        headersObj[key] = val;
      });
      const headersFormatted = JSON.stringify(headersObj, null, 2);

      const rawText = await httpResponse.text();
      let dataFormatted = rawText;
      const contentLength = httpResponse.headers.get('content-length');
      const parsedContentLength = contentLength ? parseInt(contentLength, 10) : NaN;
      const dataSize =
        !Number.isNaN(parsedContentLength) && parsedContentLength >= 0
          ? parsedContentLength
          : new TextEncoder().encode(rawText).byteLength;

      if (rawText.trim()) {
        try {
          const json = JSON.parse(rawText);
          dataFormatted = JSON.stringify(json, null, 2);
        } catch {
          dataFormatted = rawText;
        }
      }

      // 请求期间切换了端点 / 发了新请求 / 点了取消：丢弃旧响应，避免覆盖当前状态
      if (requestSeqRef.current !== reqId) return;
      setResponse({
        loading: false,
        status: httpResponse.status,
        data: dataFormatted,
        headers: headersFormatted,
        time: duration,
        size: dataSize,
        error: null,
      });
    } catch (error) {
      if (requestSeqRef.current !== reqId) return;
      const endTime = performance.now();
      const duration = Math.round(endTime - startTime);
      if (error instanceof Error && error.name === 'AbortError') {
        setResponse(EMPTY_RESPONSE);
      } else {
        setResponse({
          loading: false,
          status: 0,
          data: null,
          headers: null,
          time: duration,
          size: 0,
          error: error instanceof Error ? error.message : 'Unknown Network Error',
        });
      }
    } finally {
      if (requestSeqRef.current === reqId) {
        abortControllerRef.current = null;
      }
    }
  };

  const res = response;

  return (
    <div className={`amll-api-drawer ${open ? 'open' : ''}`}>
      <div className="drawer-resize-handle" onMouseDown={handleMouseDown} />
      <div className="drawer-header">
        <h3>在线测试</h3>
        <button className="close-btn" onClick={onClose} title="关闭">
          <X size={20} strokeWidth={2.5} />
        </button>
      </div>

      <div className="drawer-content">
        <div className="address-bar-container">
          <div className="address-bar">
            <span className={`method ${endpoint.method.toLowerCase()}`}>{endpoint.method}</span>
            <input
              type="text"
              className="url-input"
              value={requestUrl}
              onChange={(e) => setRequestUrl(e.target.value)}
              placeholder={`${API_BASE_URL}/...`}
            />
          </div>
          <button
            className={`send-btn ${res.loading ? 'cancel-mode' : ''}`}
            onClick={res.loading ? handleCancel : () => void handleSend()}
          >
            {res.loading ? (
              <>
                <Loader2 size={13} className="send-spinner spin" />取 消
              </>
            ) : (
              '发 送'
            )}
          </button>
        </div>

        {endpoint.authRequired && (
          <div className="params-section">
            <h4>鉴权参数</h4>
            <div className="params-table">
              <div className="params-table-row auth-row">
                <div className="col-chk">
                  <Key size={14} className="auth-param-icon" />
                </div>
                <div className="col-key">
                  <input
                    type="text"
                    value="Bearer Token"
                    disabled
                    readOnly
                    className="path-key-input"
                  />
                </div>
                <div className="col-val">
                  <input
                    type="password"
                    value={token}
                    onChange={(e) => handleTokenChange(e.target.value)}
                    placeholder="4653679905858000d..."
                  />
                </div>
                <div className="col-action">
                  <ApiTooltip content="鉴权用的 Bearer Token" required={true} placement="left">
                    <button type="button" className="row-info-btn is-required">
                      <Info size={15} />
                    </button>
                  </ApiTooltip>
                </div>
              </div>
            </div>
          </div>
        )}

        {endpoint.pathParams && endpoint.pathParams.length > 0 && (
          <div className="params-section">
            <h4>路径参数</h4>
            <div className="params-table">
              {endpoint.pathParams.map((p) => {
                const description = p.description || p.placeholder || '';
                return (
                  <div className="params-table-row path-row" key={p.name}>
                    <div className="col-chk">
                      <Braces size={14} className="path-param-icon" />
                    </div>
                    <div className="col-key">
                      <input
                        type="text"
                        value={p.name}
                        disabled
                        readOnly
                        className="path-key-input"
                      />
                    </div>
                    <div className="col-val">
                      <input
                        type="text"
                        value={pathParamsState[p.name] ?? ''}
                        onChange={(e) => updatePathParam(p.name, e.target.value)}
                        placeholder={p.placeholder || 'Value'}
                      />
                    </div>
                    <div className="col-action">
                      <ApiTooltip content={description} required={p.required} placement="left">
                        <button
                          type="button"
                          className={`row-info-btn ${p.required ? 'is-required' : ''}`}
                        >
                          <Info size={15} />
                        </button>
                      </ApiTooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="params-section">
          <h4>请求参数</h4>
          <div className="params-table">
            {params.map((p, index) => {
              const isLastEmptyRow = index === params.length - 1;
              const paramDef = endpoint.params?.find((def) => def.name === p.key);
              const isRequired = paramDef?.required ?? false;
              const paramDescription = !isLastEmptyRow
                ? paramDef?.description || (p.key ? '自定义参数' : '')
                : '';
              const infoDescription = !isLastEmptyRow ? paramDescription : '';
              const valuePlaceholder = isLastEmptyRow ? '' : paramDef?.placeholder || 'Value';

              return (
                <div className="params-table-row" key={p.id}>
                  <div className="col-chk">
                    {!isLastEmptyRow && (
                      <button
                        className={`icon-checkbox ${p.enabled ? 'checked' : ''}`}
                        onClick={() => updateParam(p.id, 'enabled', !p.enabled)}
                        title={p.enabled ? '禁用此参数' : '启用此参数'}
                      >
                        {p.enabled ? <CheckCircle2 size={16} /> : <Circle size={16} />}
                      </button>
                    )}
                  </div>
                  <div className="col-key">
                    <input
                      type="text"
                      value={p.key}
                      onChange={(e) => updateParam(p.id, 'key', e.target.value)}
                      placeholder={isLastEmptyRow ? '添加参数' : 'Key'}
                    />
                  </div>
                  <div className="col-val">
                    <input
                      type="text"
                      value={p.value}
                      onChange={(e) => updateParam(p.id, 'value', e.target.value)}
                      placeholder={valuePlaceholder}
                    />
                  </div>
                  <div className="col-del">
                    {!isLastEmptyRow && (
                      <div className="row-actions-group">
                        {infoDescription && (
                          <ApiTooltip
                            content={infoDescription}
                            required={paramDef ? isRequired : false}
                            placement="left"
                          >
                            <button
                              type="button"
                              className={`row-info-btn ${isRequired ? 'is-required' : ''}`}
                            >
                              <Info size={15} />
                            </button>
                          </ApiTooltip>
                        )}
                        <button
                          type="button"
                          className="row-del-btn"
                          onClick={() => removeParam(p.id)}
                          title="删除"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {endpoint.body && (
          <div className="params-section">
            <h4>
              请求体
              <span style={{ fontWeight: 400, opacity: 0.7 }}>
                {endpoint.body.format === 'json' ? 'application/json' : 'text/plain'}
              </span>
            </h4>
            <div className="response-editor-wrapper">
              <Editor
                height="150px"
                defaultLanguage="json"
                language={endpoint.body.format === 'json' ? 'json' : 'plaintext'}
                theme={isDark ? 'amll-theme-dark' : 'amll-theme-light'}
                beforeMount={(monaco) => {
                  setMonacoRef(monaco);
                  updateMonacoThemes(monaco, isDark);
                }}
                value={bodyText}
                onChange={(value) => setBodyText(value ?? '')}
                options={EDITOR_OPTIONS}
              />
            </div>
          </div>
        )}

        <div className="response-section">
          <div className="response-header-bar">
            <div className="response-tabs">
              <button
                className={`tab-btn ${activeTab === 'body' ? 'active' : ''}`}
                onClick={() => setActiveTab('body')}
              >
                body
              </button>
              <button
                className={`tab-btn ${activeTab === 'headers' ? 'active' : ''}`}
                onClick={() => setActiveTab('headers')}
              >
                headers
              </button>
            </div>
            {res.status !== null && (
              <div className="response-metrics">
                <span className={`status s-${res.status}`}>{res.status}</span>
                <span className="dot-divider">·</span>
                <span className="metric-item">{formatTime(res.time)}</span>
                <span className="dot-divider">·</span>
                <span className="metric-item">{formatBytes(res.size)}</span>
              </div>
            )}
          </div>
          {(() => {
            const isUnsent = res.status === null && !res.loading && !res.data && !res.error;
            const showPlaceholder = res.loading || isUnsent;
            const showBodyEditor = !showPlaceholder && activeTab === 'body';
            const showHeadersTable = !showPlaceholder && activeTab === 'headers';

            return (
              <div className="response-content-wrapper">
                {showPlaceholder && (
                  <div
                    className={`response-status-placeholder ${res.loading ? 'loading' : 'idle'}`}
                  >
                    {res.loading ? (
                      <Loader2 size={24} className="placeholder-icon spin" />
                    ) : (
                      <Send size={22} className="placeholder-icon" />
                    )}
                    <div className="placeholder-title">
                      {res.loading ? '正在等待响应' : '发送请求以进行调试'}
                    </div>
                    {res.loading && (
                      <div className="placeholder-subtitle">{formatElapsedTime(elapsedTime)}</div>
                    )}
                  </div>
                )}
                {(() => {
                  const contentValue = res.data ?? res.error ?? '';
                  const isJsonContent = (() => {
                    if (!contentValue.trim()) return false;
                    try {
                      JSON.parse(contentValue);
                      return true;
                    } catch {
                      return false;
                    }
                  })();

                  return (
                    <div
                      className="response-editor-wrapper"
                      style={{ display: showBodyEditor ? 'block' : 'none' }}
                    >
                      <Editor
                        height="280px"
                        defaultLanguage="json"
                        language={isJsonContent ? 'json' : 'plaintext'}
                        theme={isDark ? 'amll-theme-dark' : 'amll-theme-light'}
                        beforeMount={(monaco) => {
                          setMonacoRef(monaco);
                          updateMonacoThemes(monaco, isDark);
                        }}
                        value={contentValue}
                        onChange={(value) => {
                          setResponse((prev) => ({
                            ...prev,
                            data: value ?? '',
                          }));
                        }}
                        options={EDITOR_OPTIONS}
                      />
                    </div>
                  );
                })()}

                <div
                  className="response-headers-wrapper"
                  style={{ display: showHeadersTable ? 'block' : 'none' }}
                >
                  {(() => {
                    let headerPairs: [string, string][] = [];
                    if (res.headers) {
                      try {
                        headerPairs = Object.entries(JSON.parse(res.headers));
                      } catch {
                        headerPairs = [];
                      }
                    }
                    return headerPairs.length > 0 ? (
                      <table className="headers-table">
                        <thead>
                          <tr>
                            <th>Key</th>
                            <th>Value</th>
                          </tr>
                        </thead>
                        <tbody>
                          {headerPairs.map(([key, val]) => (
                            <tr key={key}>
                              <td className="header-key">{key}</td>
                              <td className="header-val">{val}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <div className="headers-empty">暂无响应头信息</div>
                    );
                  })()}
                </div>
              </div>
            );
          })()}
        </div>
      </div>
    </div>
  );
}

/** API 调试抽屉*/
export function ApiTester({ open, endpointId, session, onClose }: ApiTesterProps) {
  const endpoint = getApiDocEndpoint(endpointId);
  if (!endpoint) return null;
  return <ApiTesterDrawer open={open} endpoint={endpoint} session={session} onClose={onClose} />;
}
