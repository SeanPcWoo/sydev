import { readFileSync, writeFileSync } from 'fs';

/**
 * SylixOS 的源码、Makefile、config.mk 大量使用 GB2312/GB18030 编码的中文注释。
 * 按 utf-8 读写会把这些字节替换成 U+FFFD，造成整份文件被改写。
 *
 * 这里统一用 latin1 做“字节 ↔ 字符”一一映射：读取后对 ASCII 部分做正则修改，写回时字节原样保留。
 * 插入的新内容（例如含中文的路径）需先用 toByteString 转成 UTF-8 字节对应的 latin1 字符串。
 */
export function readByteText(filePath: string): string {
  return readFileSync(filePath, 'latin1');
}

export function writeByteText(filePath: string, content: string): void {
  writeFileSync(filePath, Buffer.from(content, 'latin1'));
}

/** 把普通（UTF-16）字符串转成其 UTF-8 字节序列对应的 latin1 字符串，便于插入 readByteText 得到的内容 */
export function toByteString(value: string): string {
  return Buffer.from(value, 'utf8').toString('latin1');
}

/** 正则 replace 的替换串里 `$` 有特殊含义，插入任意值前需要转义 */
export function escapeReplacement(value: string): string {
  return value.replace(/\$/g, '$$$$');
}
