import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin, type Rolldown } from 'vite'

const apiOrigin = `http://127.0.0.1:${process.env.PORT || '8080'}`

// Fetches a workspace's scripts and styles along with the first script, instead of once that has run.
function preloadWorkspaces(): Plugin {
  const workspaces = { '/system-design': '/src/App.tsx', '/application-design': '/src/ApplicationDesign.tsx' }
  return {
    name: 'preload-workspaces',
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        if (!bundle) return
        const chunks = new Map(Object.values(bundle).filter((file) => file.type === 'chunk').map((chunk) => [chunk.fileName, chunk]))
        const filesOf = (chunk: Rolldown.OutputChunk): string[] => chunk.isEntry ? [] : // the page has this one already
          [chunk.fileName, ...(chunk.viteMetadata?.importedCss ?? []), ...chunk.imports.flatMap((name) => chunks.has(name) ? filesOf(chunks.get(name)!) : [])]
        const files = Object.fromEntries(Object.entries(workspaces).map(([path, source]) => {
          const chunk = [...chunks.values()].find((c) => c.facadeModuleId?.endsWith(source))
          if (!chunk) throw new Error(`No script was built from ${source}`)
          return [path, [...new Set(filesOf(chunk))]]
        }))
        // Ahead of the stylesheet, which scripts after it would have to wait for.
        return html.replace('<script type="module"', `<script>
      for (const file of ${JSON.stringify(files)}[location.pathname] ?? []) {
        const link = document.createElement('link')
        Object.assign(link, file.endsWith('.css') ? { rel: 'preload', as: 'style' } : { rel: 'modulepreload' }, { crossOrigin: '', href: '/' + file })
        document.head.append(link)
      }
    </script>
    $&`)
      },
    },
  }
}

export default defineConfig({
  plugins: [react(), preloadWorkspaces()],
  server: { proxy: { '/api': apiOrigin, '/mcp': apiOrigin } },
})
