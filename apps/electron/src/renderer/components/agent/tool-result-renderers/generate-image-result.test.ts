import { describe, expect, test } from 'bun:test'
import { extractGeneratedImagePaths } from './generate-image-result'
describe('extractGeneratedImagePaths', () => {
  test('parses agent summary', () => {
    expect(extractGeneratedImagePaths('已用 百炼（qwen-image）生成 2 张图片，已显示给用户，文件：/h/.proma/ws/generated-images/a-1.png、/h/.proma/ws/generated-images/a-2.jpg。'))
      .toEqual(['/h/.proma/ws/generated-images/a-1.png', '/h/.proma/ws/generated-images/a-2.jpg'])
  })
  test('ignores text without images', () => {
    expect(extractGeneratedImagePaths('生图失败：超时')).toEqual([])
  })
})
