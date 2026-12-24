import { Button } from '@astryxdesign/core/Button'
import { ClickableCard } from '@astryxdesign/core/ClickableCard'
import { Grid } from '@astryxdesign/core/Grid'
import { Layout, LayoutContent } from '@astryxdesign/core/Layout'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Heading, Text } from '@astryxdesign/core/Text'
import { useMediaQuery } from '@astryxdesign/core/hooks'
import { DesignLibrary } from './DesignLibrary'
import { APPLICATION_DESIGN_PATH, exampleURL, SYSTEM_DESIGN_PATH } from './navigation'
import { scenarios } from './scenarios'

const features = [
  {
    title: 'Build an architecture',
    description: 'Connect load balancers, gateways, caches, queues, and databases. Pick generic components or AWS, Google Cloud, and Azure presets, and group them by region or network.',
  },
  {
    title: 'Watch traffic live',
    description: 'Adjust requests per second, trigger a 3× spike, or pause and reset the simulation. See traffic move and track utilization, latency, throughput, and dropped requests.',
  },
  {
    title: 'Route different request types',
    description: 'Give reads, writes, and other requests their own traffic weights and paths. Set a queueable share and compare queue acknowledgements with synchronous responses.',
  },
  {
    title: 'Run repeatable load tests',
    description: 'Ramp, spike, or hold traffic, follow a whole day, or replay traffic you recorded, for up to 24 hours. See which component saturates first and compare latency, failure rates, and throughput by request type.',
  },
  {
    title: 'Try fixes with Claude or ChatGPT',
    description: 'Use the Headroom connector with Claude or ChatGPT, or bring an Anthropic API key. Try proposed changes and rerun the same test to compare the results.',
  },
  {
    title: 'Save and share designs',
    description: 'Sign in to save named copies in My designs. Your main workspace autosaves in your browser, and share links include the architecture, settings, and request routes.',
  },
]

export default function Home({ theme, onToggleTheme }: {
  theme: 'light' | 'dark'
  onToggleTheme: () => void
}) {
  const isNarrow = useMediaQuery('(max-width: 640px)', true)

  return (
    <section className="home" id="top">
      <Layout
        height="auto"
        contentWidth={1200}
        header={
          <HStack as="header" className="home__header" hAlign="between" vAlign="center" wrap="wrap" paddingInline={isNarrow ? 4 : 8} paddingBlock={4}>
            <HStack gap={2} vAlign="center">
              <img src="/favicon.svg" width={30} height={30} alt="" />
              <p className="wordmark">Headroom</p>
            </HStack>
            <nav className="home__nav" aria-label="Product">
              <a href="#workspaces">Workspaces</a>
              <a href="#features">Features</a>
              <a href="#examples">Examples</a>
            </nav>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <DesignLibrary />
              <Button label={theme === 'light' ? 'Dark mode' : 'Light mode'} size="sm" onClick={onToggleTheme} />
            </HStack>
          </HStack>
        }
        content={
          <LayoutContent role="main" padding={isNarrow ? 4 : 8} isScrollable={false}>
            <VStack gap={isNarrow ? 6 : 10}>
              <section className="home__hero" aria-labelledby="home-title">
                <VStack className="home__intro" gap={4} hAlign="start">
                  <p className="home__eyebrow">System design simulator</p>
                  <Heading className="home__title" id="home-title" level={1} type="display-1">
                    See where your system <em>breaks.</em>
                  </Heading>
                  <p className="home__description">
                    Sketch an architecture, change the traffic mix, and see which component hits its limit first.
                  </p>
                  <HStack gap={3} wrap="wrap" vAlign="center">
                    <a className="home__primary" href={SYSTEM_DESIGN_PATH}>
                      Open simulator <b aria-hidden="true">↗</b>
                    </a>
                    <a className="home__text-link" href="#examples">Browse examples</a>
                  </HStack>
                </VStack>

                <figure className="home__preview">
                  <figcaption className="home__preview-heading">
                    <strong>Example run</strong>
                    <a className="home__text-link" href={exampleURL('read-heavy-cache')}>Read-heavy with cache</a>
                  </figcaption>
                  <img
                    src={theme === 'light' ? '/simulator-preview.jpg' : '/simulator-preview-dark.jpg'}
                    width={1600}
                    height={1000}
                    alt="Traffic fans out to three overloaded application servers before reaching a cache and database."
                  />
                  <dl className="home__metrics">
                    <dt>Offered traffic</dt>
                    <dd>1.1k <small>req/s</small></dd>
                    <dt>Average latency</dt>
                    <dd>1,026 <small>ms</small></dd>
                    <dt>Failed requests</dt>
                    <dd className="home__metric--failure">15%</dd>
                  </dl>
                </figure>
              </section>

              <section className="home__product-section" id="workspaces" aria-labelledby="home-workspaces-title">
                <Heading className="home__section-title" id="home-workspaces-title" level={2}>Design workspaces</Heading>
                <Grid columns={{ minWidth: 240, max: 2 }} gap={4}>
                  <ClickableCard href={SYSTEM_DESIGN_PATH} label="Open System Design" padding={5}>
                    <VStack gap={2}>
                      <HStack hAlign="between" vAlign="center" gap={2}>
                        <Heading level={3}>System Design</Heading>
                        <b className="home__workspace-arrow" aria-hidden="true">↗</b>
                      </HStack>
                      <Text as="p" color="secondary">Compare request routes, queue behavior, and capacity under load.</Text>
                    </VStack>
                  </ClickableCard>
                  <ClickableCard href={APPLICATION_DESIGN_PATH} label="Open Application Design" padding={5}>
                    <VStack gap={2}>
                      <HStack hAlign="between" vAlign="center" gap={2}>
                        <Heading level={3}>Application Design</Heading>
                        <b className="home__workspace-arrow" aria-hidden="true">↗</b>
                      </HStack>
                      <Text as="p" color="secondary">Map screens, decisions, and outcomes, then walk through each user journey.</Text>
                    </VStack>
                  </ClickableCard>
                </Grid>
              </section>

              <section className="home__product-section" id="features" aria-labelledby="home-features-title">
                <Heading className="home__section-title" id="home-features-title" level={2}>What you can do in System Design</Heading>
                <ul className="home__feature-list">
                  {features.map((feature) => (
                    <li key={feature.title}>
                      <Heading level={3}>{feature.title}</Heading>
                      <Text as="p" color="secondary">{feature.description}</Text>
                    </li>
                  ))}
                </ul>
              </section>

              <section className="home__product-section" id="examples" aria-labelledby="home-examples-title">
                <Heading className="home__section-title" id="home-examples-title" level={2}>Try a built-in example</Heading>
                <p className="home__section-note">Examples open in a separate workspace, so you can experiment and return to your saved design.</p>
                <ul className="home__example-list">
                  {scenarios.map((scenario) => (
                    <li key={scenario.id}>
                      <a className="home__example-link" href={exampleURL(scenario.id)}>
                        <strong>{scenario.name}</strong>
                        <Text as="p" color="secondary">{scenario.blurb}</Text>
                        <b className="home__workspace-arrow" aria-hidden="true">↗</b>
                      </a>
                    </li>
                  ))}
                </ul>
              </section>

              <footer className="home__footer">
                <a className="home__text-link" href="#top">Back to top</a>
                <a className="home__text-link" href={SYSTEM_DESIGN_PATH}>Open simulator <b aria-hidden="true">↗</b></a>
              </footer>
            </VStack>
          </LayoutContent>
        }
      />
    </section>
  )
}
