import './home.css'
import { Bridge } from './Bridge'
import { challenges, passedChallenges } from './challenges'
import { DesignLibrary } from './DesignLibrary'
import { Icon, Mark, type IconName } from './icons'
import { APPLICATION_DESIGN_PATH, challengeURL, exampleURL, SYSTEM_DESIGN_PATH } from './navigation'
import { scenarios } from './scenarios'
import { targetsText } from './sharedChallenge'

const features: { icon: IconName; title: string; description: string }[] = [
  {
    icon: 'add',
    title: 'Build from real parts',
    description: 'Place load balancers, caches, queues and databases, or pick from over 100 AWS, Google Cloud and Azure services.',
  },
  {
    icon: 'play',
    title: 'Watch it under load',
    description: 'Change the traffic, send a 3× spike or take a component down. Load, latency, failures and cost update as you go.',
  },
  {
    icon: 'split',
    title: 'Mix request types',
    description: 'Give reads, writes and other requests their own share of the traffic and their own route.',
  },
  {
    icon: 'test',
    title: 'Run load tests',
    description: 'Ramp, spike or hold traffic, or replay traffic you recorded, for up to 24 hours. See what fills first and when requests start to fail.',
  },
  {
    icon: 'ask',
    title: 'Ask Claude or ChatGPT',
    description: 'Connect Headroom to either one, or use an Anthropic API key. Try a suggested fix, then run the same test again.',
  },
  {
    icon: 'folder',
    title: 'Save and share',
    description: 'Your work autosaves in this browser. Sign in to keep named designs, or send a link that holds the whole design.',
  },
]

export default function Home({ theme, onToggleTheme }: { theme: 'light' | 'dark'; onToggleTheme: () => void }) {
  const passed = passedChallenges()
  const picture = theme === 'light' ? '' : '-dark'
  const themeLabel = `Switch to ${theme === 'light' ? 'dark' : 'light'} theme`
  return (
    <div className="home" id="top">
      <header className="home__bar">
        <p className="wordmark"><a className="wordmark__home" href="#top"><Mark size={30} /> <span>Headroom</span></a></p>
        <nav aria-label="On this page">
          <a href="#workspaces">Workspaces</a>
          <a href="#features">Features</a>
          <a href="#examples">Examples</a>
          <a href="#challenges">Challenges</a>
        </nav>
        <div className="home__account">
          <DesignLibrary />
          <button type="button" className="btn btn--icon btn--bare" aria-label={themeLabel} title={themeLabel} onClick={onToggleTheme}>
            <Icon name={theme === 'light' ? 'moon' : 'sun'} />
          </button>
        </div>
      </header>

      <main>
        <section className="hero" aria-labelledby="home-title">
          <h1 id="home-title">How much headroom does your system have?</h1>
          <div className="hero__intro">
            <p>Draw the architecture, turn up the traffic, and see which component fills up first.</p>
            <div className="hero__actions">
              <a className="btn btn--primary btn--large" href={SYSTEM_DESIGN_PATH}>Open the simulator</a>
              <a className="btn btn--large" href="#examples">Try an example</a>
            </div>
          </div>
        </section>
        <Bridge />

        <section className="home__section" id="workspaces" aria-labelledby="workspaces-title">
          <h2 id="workspaces-title">Two places to work</h2>
          <div className="places">
            <a className="place" href={SYSTEM_DESIGN_PATH}>
              <img src={`/simulator-preview${picture}.jpg`} width={1600} height={1000} loading="lazy"
                alt="A load balancer sends traffic to three overloaded app servers, then on to a cache and a database." />
              <h3>System Design</h3>
              <p>Work out how much traffic an architecture can take, what it costs, and what breaks first.</p>
            </a>
            <a className="place" href={APPLICATION_DESIGN_PATH}>
              <img src={`/application-preview${picture}.jpg`} width={1600} height={1000} loading="lazy"
                alt="A checkout flow from the cart to a payment decision, which leads to a confirmed order or a retry." />
              <h3>Application Design</h3>
              <p>Map the screens, decisions and outcomes of an app, then walk through it the way a user would.</p>
            </a>
          </div>
        </section>

        <section className="home__section" id="features" aria-labelledby="features-title">
          <h2 id="features-title">What you can do in System Design</h2>
          <ul className="features">
            {features.map((f) => (
              <li key={f.title}>
                <span className="features__icon"><Icon name={f.icon} size={24} /></span>
                <h3>{f.title}</h3>
                <p>{f.description}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="home__section" id="examples" aria-labelledby="examples-title">
          <h2 id="examples-title">Start from an example</h2>
          <p className="home__note">Examples open on their own, so your saved work stays as it is.</p>
          <ul className="examples">
            {scenarios.map((s) => (
              <li key={s.id}>
                <a href={exampleURL(s.id)}>
                  <strong>{s.name}</strong>
                  <span>{s.blurb}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>

        <section className="home__section" id="challenges" aria-labelledby="challenges-title">
          <div className="gantry">
            <h2 id="challenges-title">Take on a challenge</h2>
            <p className="home__note">Each one is a design that fails its load test. Change it until it passes.</p>
            <ul>
              {challenges.map((c) => (
                <li key={c.id}>
                  <a href={challengeURL(c.id)}>
                    <strong>{c.name}{passed.has(c.id) && <em>Passed</em>}</strong>
                    <span>{targetsText(c.slo, c.catchUp).replace(/^f/, 'F')}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>

      <footer className="home__footer">
        <p className="wordmark"><a className="wordmark__home" href="#top"><Mark size={24} /> <span>Headroom</span></a></p>
        <nav aria-label="Workspaces">
          <a href={SYSTEM_DESIGN_PATH}>System Design</a>
          <a href={APPLICATION_DESIGN_PATH}>Application Design</a>
        </nav>
      </footer>
    </div>
  )
}
