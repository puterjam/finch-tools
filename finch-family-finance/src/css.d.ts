/** esbuild 用 `--loader:.css=text` 把 CSS 当纯文本打进 bundle。
 *  这里只声明模块形状，给 tsc 看；运行时拿到的是文件内容字符串。 */
declare module '*.css' {
  const css: string;
  export default css;
}

declare module '@finchtoys/ui/style.css' {
  const css: string;
  export default css;
}
