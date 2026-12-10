import { createFileRoute } from '@tanstack/react-router'

import { siteUrl } from '~/utils/site'

/**
 * Prerendered to `/robots.txt`.
 */
export const Route = createFileRoute('/robots-txt')({
    server: {
        handlers: {
            GET: async () => {
                const body = `User-agent: *
Allow: /

Sitemap: ${siteUrl}/sitemap.xml
`

                return new Response(body, {
                    headers: {
                        'Content-Type': 'text/plain; charset=utf-8',
                    },
                })
            },
        },
    },
})
