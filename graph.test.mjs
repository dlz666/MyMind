import { test } from 'node:test'
import assert from 'node:assert/strict'
import { example, indexGraph, migrate, suggestions, validate } from './web/graph.mjs'

test('迁移时保留数字目标 0、笔记、用户自评和先修，清除演示自评', () => {
  const g = migrate({ goal: 0, nodes: [
    { id: 0, name: '阅读', note: '回到第 3 页', parents: [1], level: 1 },
    { id: 1, name: '基础', note: '', parents: [], level: 2, demo: true }
  ] })
  assert.deepEqual(g.goals[0].targetNodeIds, ['0'])
  assert.equal(g.nodes[0].note, '回到第 3 页')
  assert.deepEqual(g.nodes.map(n => n.level), [1, 0])
  assert.deepEqual(indexGraph(g).before('0'), ['1'])
})

test('版本 2 的分类目标展开一次，后续增加子项不更改原范围', () => {
  const old = example()
  old.version = 2
  old.nodes[1].parentId = '0'
  old.goals[0].targetNodeIds = ['0']
  const g = migrate(old)
  g.nodes[2].parentId = '0'
  assert.deepEqual(g.goals[0].targetNodeIds, ['1'])
})

test('先修和归属各自防环，普通关联不干扰先修', () => {
  const g = example()
  g.edges.push({ from: '3', to: '0', type: 'related' })
  validate(g)
  g.edges.at(-1).type = 'prereq'
  assert.throws(() => validate(g), /先修/)
  g.edges.pop()
  g.nodes[0].parentId = '1'
  g.nodes[1].parentId = '0'
  assert.throws(() => validate(g), /分类/)
})

test('共享先修只出现一次，已掌握仍可留疑问', () => {
  const g = example()
  g.nodes[3].level = 2
  g.nodes[3].note = '? 分块时怎么办'
  const items = suggestions(indexGraph(g), ['6','7'])
  const shared = items.filter(x => x.n.id === '3')
  assert.equal(shared.length, 1)
  assert.equal(shared[0].priority, 2)
  assert.deepEqual(shared[0].targets, ['KV Cache', 'FlashAttention'])
  assert.equal(g.nodes[3].level, 2)
})
