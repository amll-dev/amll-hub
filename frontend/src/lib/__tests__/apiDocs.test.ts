import { describe, expect, it } from 'vitest';
import {
  API_DOC_ENDPOINTS,
  formatEndpointPath,
  getApiDocEndpoint,
  initialPathParams,
  injectApiTesterTriggers,
} from '@/lib/apiDocs';
import { renderDocsMarkdown } from '@/lib/markdown';

describe('apiDocs', () => {
  it('所有端点 id 唯一且路径参数占位符都有定义', () => {
    const ids = API_DOC_ENDPOINTS.map((endpoint) => endpoint.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const endpoint of API_DOC_ENDPOINTS) {
      const placeholders = [...endpoint.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      const defined = (endpoint.pathParams ?? []).map((param) => param.name);
      expect(placeholders.sort()).toEqual(defined.sort());
    }
  });

  it('每个参数都带描述，供调试器 tooltip 使用', () => {
    for (const endpoint of API_DOC_ENDPOINTS) {
      for (const param of [...(endpoint.pathParams ?? []), ...(endpoint.params ?? [])]) {
        expect(param.description, `${endpoint.id}.${param.name}`).toBeTruthy();
      }
    }
  });

  it('替换路径参数并编码，未填写的保留占位符', () => {
    const endpoint = getApiDocEndpoint('hubLyricFile');
    if (!endpoint) return;
    expect(
      formatEndpointPath(endpoint, {
        folder: 'raw-lyrics',
        filename: '1768754400682-250306205-r6IrpmBd.ttml',
      })
    ).toBe('/api/v1/lyrics/raw-lyrics/1768754400682-250306205-r6IrpmBd.ttml');

    expect(formatEndpointPath(endpoint, { folder: '', filename: 'a b.ttml' })).toBe(
      '/api/v1/lyrics/{folder}/a%20b.ttml'
    );
  });

  it('按占位符预填路径参数默认值', () => {
    const endpoint = getApiDocEndpoint('hubDocDetail');
    if (!endpoint) return;
    expect(initialPathParams(endpoint)).toEqual({ slug: 'api-overview' });
  });

  it('把 [[api:id]] 标记替换为 amll.dev 风格的接口卡片，未知 id 原样保留', () => {
    const html = injectApiTesterTriggers('前文\n\n[[api:searchLyrics]]\n\n[[api:not-exist]]');
    expect(html).toContain('<div class="amll-api-card">');
    expect(html).toContain('class="method get"');
    expect(html).toContain('class="card-path">/v1/lyrics/search');
    expect(html).toContain('data-api-trigger="searchLyrics"');
    expect(html).toContain('>调 试<');
    expect(html).toContain('[[api:not-exist]]');
  });

  it('渲染 Markdown 后保留接口卡片结构与 data 属性', () => {
    const html = renderDocsMarkdown(injectApiTesterTriggers('[[api:searchLyrics]]'));
    expect(html).toContain('class="amll-api-card"');
    expect(html).toContain('data-api-trigger="searchLyrics"');
    expect(html).toContain('card-debug-btn');
  });
});
