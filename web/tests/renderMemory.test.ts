import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_LIVE_RENDERED_BODIES,
  MEMORY_RELEASED_EVENT,
  countLiveRenderedBodies,
  countVisibleRenderedBodies,
  enforceRenderedBodyBudgetNow,
  getRenderScope,
  getRenderedBodyStats,
  notifyMemoryReleased,
  registerMemoryReleaser,
  registerRenderedBody,
  releaseRenderedBodies,
  releaseRuntimeMemory,
  resetRenderMemoryForTests,
  setMaxLiveRenderedBodies,
  setRenderedBodyVisible,
  setRenderScope,
  touchRenderedBody,
} from '../src/utils/renderMemory.ts';

interface FakeBody {
  id: string;
  scope: string;
  live: boolean;
}

function makeBody(id: string, scope = ''): FakeBody {
  return { id, scope, live: true };
}

function track(bodies: FakeBody[], body: FakeBody): () => void {
  bodies.push(body);
  return registerRenderedBody({
    id: body.id,
    scope: body.scope,
    isLive: () => body.live,
    release: () => {
      if (!body.live) return false;
      body.live = false;
      return true;
    },
  });
}

test('renderMemory 预算按最久未使用顺序回收未在视口内的正文', () => {
  resetRenderMemoryForTests();
  const bodies: FakeBody[] = [];
  setMaxLiveRenderedBodies(3);
  for (const id of ['a', 'b', 'c', 'd']) {
    track(bodies, makeBody(id));
  }
  assert.equal(countLiveRenderedBodies(), 4);

  // d 与 b 在视口内：回收只能落在 a、c 上
  setRenderedBodyVisible('d', true);
  setRenderedBodyVisible('b', true);
  const released = enforceRenderedBodyBudgetNow();
  assert.equal(released, 1);
  assert.equal(countLiveRenderedBodies(), 3);
  assert.equal(bodies.find((b) => b.id === 'a')?.live, false, '最久未使用的 a 应先被回收');
  assert.equal(bodies.find((b) => b.id === 'b')?.live, true, '视口内的正文不得被回收');
  resetRenderMemoryForTests();
});

test('renderMemory 预算不回收视口内正文，宁可短暂超出上限', () => {
  resetRenderMemoryForTests();
  const bodies: FakeBody[] = [];
  setMaxLiveRenderedBodies(1);
  for (const id of ['a', 'b']) {
    track(bodies, makeBody(id));
    setRenderedBodyVisible(id, true);
  }
  assert.equal(enforceRenderedBodyBudgetNow(), 0);
  assert.equal(countLiveRenderedBodies(), 2);
  resetRenderMemoryForTests();
});

test('renderMemory touch 影响回收顺序', () => {
  resetRenderMemoryForTests();
  const bodies: FakeBody[] = [];
  setMaxLiveRenderedBodies(2);
  track(bodies, makeBody('a'));
  track(bodies, makeBody('b'));
  touchRenderedBody('a');
  track(bodies, makeBody('c'));
  assert.equal(enforceRenderedBodyBudgetNow(), 1);
  assert.equal(bodies.find((b) => b.id === 'b')?.live, false, '刚被访问过的 a 不应被优先回收');
  assert.equal(bodies.find((b) => b.id === 'a')?.live, true);
  resetRenderMemoryForTests();
});

test('renderMemory 切换作用域释放上一作用域已渲染正文', () => {
  resetRenderMemoryForTests();
  const bodies: FakeBody[] = [];
  setRenderScope('tg:alice');
  track(bodies, makeBody('rich-a', getRenderScope()));
  track(bodies, makeBody('rich-b', getRenderScope()));

  const released = setRenderScope('tg:bob');
  assert.equal(released, 2);
  assert.equal(countLiveRenderedBodies(), 0);
  assert.equal(getRenderScope(), 'tg:bob');

  // 同一作用域重复设置不应重复释放
  track(bodies, makeBody('rich-c', getRenderScope()));
  assert.equal(setRenderScope('tg:bob'), 0);
  assert.equal(countLiveRenderedBodies(), 1);
  resetRenderMemoryForTests();
});

test('renderMemory 注销后不再计入已渲染数量', () => {
  resetRenderMemoryForTests();
  const bodies: FakeBody[] = [];
  const body = makeBody('rich-x');
  const unregister = track(bodies, body);
  assert.equal(countLiveRenderedBodies(), 1);
  unregister();
  assert.equal(countLiveRenderedBodies(), 0);
  assert.equal(getRenderedBodyStats().registered, 0);
  resetRenderMemoryForTests();
});

test('renderMemory 主动释放会清空全部正文并执行已注册的缓存裁剪', () => {
  resetRenderMemoryForTests();
  const bodies: FakeBody[] = [];
  setMaxLiveRenderedBodies(DEFAULT_MAX_LIVE_RENDERED_BODIES);
  track(bodies, makeBody('rich-1'));
  track(bodies, makeBody('rich-2'));

  let cachePrunes = 0;
  const unregister = registerMemoryReleaser(() => {
    cachePrunes += 1;
    return 3;
  });
  const badUnregister = registerMemoryReleaser(() => {
    throw new Error('裁剪失败不得影响其余释放');
  });

  const stats = releaseRuntimeMemory();
  assert.equal(stats.releasedBodies, 2);
  assert.equal(stats.releasedCaches, 3);
  assert.equal(cachePrunes, 1);
  assert.equal(countLiveRenderedBodies(), 0);

  unregister();
  badUnregister();
  resetRenderMemoryForTests();
});

test('renderMemory 主动释放默认跳过视口内正文，屏幕上正在看的内容不重建', () => {
  resetRenderMemoryForTests();
  const bodies: FakeBody[] = [];
  track(bodies, makeBody('visible-1'));
  track(bodies, makeBody('visible-2'));
  track(bodies, makeBody('offscreen-1'));
  track(bodies, makeBody('offscreen-2'));
  setRenderedBodyVisible('visible-1', true);
  setRenderedBodyVisible('visible-2', true);
  assert.equal(countVisibleRenderedBodies(), 2);

  const stats = releaseRuntimeMemory();
  assert.equal(stats.releasedBodies, 2);
  assert.equal(countLiveRenderedBodies(), 2);
  assert.equal(bodies.find((b) => b.id === 'visible-1')?.live, true);
  assert.equal(bodies.find((b) => b.id === 'visible-2')?.live, true);
  assert.equal(bodies.find((b) => b.id === 'offscreen-1')?.live, false);
  assert.equal(bodies.find((b) => b.id === 'offscreen-2')?.live, false);
  resetRenderMemoryForTests();
});

test('renderMemory 显式传入 skipVisible:false 时连视口内正文一并释放', () => {
  resetRenderMemoryForTests();
  const bodies: FakeBody[] = [];
  track(bodies, makeBody('visible-1'));
  track(bodies, makeBody('offscreen-1'));
  setRenderedBodyVisible('visible-1', true);

  const stats = releaseRuntimeMemory({ skipVisible: false });
  assert.equal(stats.releasedBodies, 2);
  assert.equal(countLiveRenderedBodies(), 0);
  resetRenderMemoryForTests();
});

test('renderMemory 释放完成事件在没有 window 时静默跳过', () => {
  assert.doesNotThrow(() => notifyMemoryReleased({ releasedBodies: 1, releasedCaches: 0 }));
  assert.equal(MEMORY_RELEASED_EVENT, 'maillite:memory-released');
});

test('renderMemory 几何可见性（isVisible）优先：屏幕上的正文不被主动释放误收', () => {
  resetRenderMemoryForTests();
  let screenLive = true;
  let offLive = true;
  registerRenderedBody({
    id: 'geo-screen',
    scope: 's',
    isLive: () => screenLive,
    isVisible: () => true,
    release: () => {
      if (!screenLive) return false;
      screenLive = false;
      return true;
    },
  });
  registerRenderedBody({
    id: 'geo-off',
    scope: 's',
    isLive: () => offLive,
    isVisible: () => false,
    release: () => {
      if (!offLive) return false;
      offLive = false;
      return true;
    },
  });
  assert.equal(countVisibleRenderedBodies(), 1);
  const stats = releaseRuntimeMemory();
  assert.equal(stats.releasedBodies, 1);
  assert.equal(screenLive, true, '几何可见的正文必须保留');
  assert.equal(offLive, false);
  resetRenderMemoryForTests();
});

test('renderMemory 预算回收同样尊重几何可见性', () => {
  resetRenderMemoryForTests();
  setMaxLiveRenderedBodies(1);
  let aLive = true;
  let bLive = true;
  registerRenderedBody({
    id: 'ga',
    scope: 's',
    isLive: () => aLive,
    isVisible: () => true,
    release: () => {
      aLive = false;
      return true;
    },
  });
  registerRenderedBody({
    id: 'gb',
    scope: 's',
    isLive: () => bLive,
    isVisible: () => false,
    release: () => {
      bLive = false;
      return true;
    },
  });
  assert.equal(enforceRenderedBodyBudgetNow(), 1);
  assert.equal(aLive, true);
  assert.equal(bLive, false);
  resetRenderMemoryForTests();
});
