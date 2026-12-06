import { createRouter, type ErrorComponentProps } from '@tanstack/react-router'

import { FrameworkLink } from '~/components/framework-link'
import { Button } from '~/components/ui/button'
import { installErrorTracking, reportError } from '~/utils/error-tracking'

import { routeTree } from './routeTree.gen'

function RouteErrorFallback({ reset }: ErrorComponentProps) {
    return (
        <main
            className="
              flex min-h-[calc(100vh-4rem)] flex-col items-center justify-center px-6 py-12
              text-center
            ">
            <div className="max-w-md space-y-4">
                <h1 className="text-2xl font-bold tracking-tight">Something went wrong</h1>
                <p className="text-sm text-fd-muted-foreground">
                    This page failed to load. Reloading usually resolves stale assets after an
                    update.
                </p>
                <div className="flex flex-col items-center justify-center gap-3 pt-2 sm:flex-row">
                    <Button variant="solid" onClick={() => window.location.reload()}>
                        Reload page
                    </Button>
                    <Button variant="outline" onClick={reset}>
                        Try again
                    </Button>
                    <Button variant="outline" render={<FrameworkLink href="/" />}>
                        Go Home
                    </Button>
                </div>
            </div>
        </main>
    )
}

export function getRouter() {
    installErrorTracking()

    return createRouter({
        routeTree,
        defaultPreload: 'intent',
        scrollRestoration: true,
        defaultOnCatch: error => {
            reportError(error)
        },
        defaultErrorComponent: RouteErrorFallback,
    })
}

declare module '@tanstack/react-router' {
    interface Register {
        router: ReturnType<typeof getRouter>
    }
}
