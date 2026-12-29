// Adapted from Gitleaks v8.28.0 config/gitleaks.toml (MIT, see THIRD_PARTY_NOTICES.md).
// Text rules only. Regular Staff handles generic assignments and private keys in secrets.ts.
// Use JS flags and capture indices, and allow punctuation next to a value in prose.
export const providers: readonly [readonly string[], RegExp][] = [
  // 1password-secret-key
  [
    ['a3-'],
    /\bA3-[A-Z0-9]{6}-(?:(?:[A-Z0-9]{11})|(?:[A-Z0-9]{6}-[A-Z0-9]{5}))-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}\b/dg,
  ],
  // 1password-service-account-token
  [['ops_'], /ops_eyJ[a-zA-Z0-9+\/]{250,}={0,3}/dg],
  // adafruit-api-key
  [
    ['adafruit'],
    /(?:adafruit)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9_-]{32})(?=[^\w-]|$)/dgi,
  ],
  // adobe-client-id
  [
    ['adobe'],
    /(?:adobe)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // adobe-client-secret
  [['p8e-'], /\b(p8e-[a-z0-9]{32})(?=[^\w-]|$)/dgi],
  // age-secret-key
  [['age-secret-key-1'], /AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}/dg],
  // airtable-api-key
  [
    ['airtable'],
    /(?:airtable)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{17})(?=[^\w-]|$)/dgi,
  ],
  // algolia-api-key
  [
    ['algolia'],
    /(?:algolia)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // alibaba-access-key-id
  [['ltai'], /\b(LTAI[a-z0-9]{20})(?=[^\w-]|$)/dgi],
  // alibaba-secret-key
  [
    ['alibaba'],
    /(?:alibaba)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{30})(?=[^\w-]|$)/dgi,
  ],
  // anthropic-admin-api-key
  [['sk-ant-admin01'], /\b(sk-ant-admin01-[a-zA-Z0-9_\-]{93}AA)(?=[^\w-]|$)/dg],
  // anthropic-api-key
  [['sk-ant-api03'], /\b(sk-ant-api03-[a-zA-Z0-9_\-]{93}AA)(?=[^\w-]|$)/dg],
  // artifactory-api-key
  [['akcp'], /\bAKCp[A-Za-z0-9]{69}\b/dg],
  // artifactory-reference-token
  [['cmvmd'], /\bcmVmd[A-Za-z0-9]{59}\b/dg],
  // asana-client-id
  [
    ['asana'],
    /(?:asana)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9]{16})(?=[^\w-]|$)/dgi,
  ],
  // asana-client-secret
  [
    ['asana'],
    /(?:asana)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // atlassian-api-token
  [
    ['atlassian', 'confluence', 'jira', 'atatt3'],
    /(?:(?:ATLASSIAN|[Aa]tlassian)|(?:CONFLUENCE|[Cc]onfluence)|(?:JIRA|[Jj]ira))(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{20}[a-f0-9]{4})(?=[^\w-]|$)|\b(ATATT3[A-Za-z0-9_\-=]{186})(?=[^\w-]|$)/dgi,
  ],
  // authress-service-client-access-key
  [
    ['sc_', 'ext_', 'scauth_', 'authress_'],
    /\b((?:sc|ext|scauth|authress)_[a-z0-9]{5,30}\.[a-z0-9]{4,6}\.(?:acc)[_-][a-z0-9-]{10,32}\.[a-z0-9+\/_=-]{30,120})(?=[^\w-]|$)/dgi,
  ],
  // aws-access-token
  [
    ['a3t', 'akia', 'asia', 'abia', 'acca'],
    /\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\b/dg,
  ],
  // azure-ad-client-secret
  [
    ['q~'],
    /(?:^|[\\'"\x60\s>=:(,)])([a-zA-Z0-9_~.]{3}\dQ~[a-zA-Z0-9_~.-]{31,34})(?:$|[\\'"\x60\s<),])/dg,
  ],
  // beamer-api-token
  [
    ['beamer'],
    /(?:beamer)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(b_[a-z0-9=_\-]{44})(?=[^\w-]|$)/dgi,
  ],
  // bitbucket-client-id
  [
    ['bitbucket'],
    /(?:bitbucket)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // bitbucket-client-secret
  [
    ['bitbucket'],
    /(?:bitbucket)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9=_\-]{64})(?=[^\w-]|$)/dgi,
  ],
  // bittrex-access-key
  [
    ['bittrex'],
    /(?:bittrex)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // bittrex-secret-key
  [
    ['bittrex'],
    /(?:bittrex)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // cisco-meraki-api-key
  [
    ['meraki'],
    /(?:(?:(?:[Mm]eraki|MERAKI))(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9a-f]{40})(?=[^\w-]|$)/dgi,
  ],
  // clickhouse-cloud-api-secret-key
  [['4b1d'], /\b(4b1d[A-Za-z0-9]{38})\b/dg],
  // clojars-api-token
  [['clojars_'], /CLOJARS_[a-z0-9]{60}/dgi],
  // cloudflare-api-key
  [
    ['cloudflare'],
    /(?:cloudflare)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9_-]{40})(?=[^\w-]|$)/dgi,
  ],
  // cloudflare-global-api-key
  [
    ['cloudflare'],
    /(?:cloudflare)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{37})(?=[^\w-]|$)/dgi,
  ],
  // cloudflare-origin-ca-key
  [['cloudflare', 'v1.0-'], /\b(v1\.0-[a-f0-9]{24}-[a-f0-9]{146})(?=[^\w-]|$)/dg],
  // codecov-access-token
  [
    ['codecov'],
    /(?:codecov)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // cohere-api-token
  [
    ['cohere', 'co_api_key'],
    /(?:(?:cohere|CO_API_KEY)(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-zA-Z0-9]{40})(?=[^\w-]|$)/dgi,
  ],
  // coinbase-access-token
  [
    ['coinbase'],
    /(?:coinbase)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9_-]{64})(?=[^\w-]|$)/dgi,
  ],
  // confluent-access-token
  [
    ['confluent'],
    /(?:confluent)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{16})(?=[^\w-]|$)/dgi,
  ],
  // confluent-secret-key
  [
    ['confluent'],
    /(?:confluent)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{64})(?=[^\w-]|$)/dgi,
  ],
  // contentful-delivery-api-token
  [
    ['contentful'],
    /(?:contentful)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9=_\-]{43})(?=[^\w-]|$)/dgi,
  ],
  // curl-auth-header
  [
    ['curl'],
    /\bcurl\b[\s\S]{0,2048}?[ \t\n\r](?:-H|--header)(?:=|[ \t]{0,5})(?:"(?:Authorization:[ \t]{0,5}(?:Basic[ \t]([a-z0-9+\/]{8,}={0,3})|(?:Bearer|(?:Api-)?Token)[ \t]([\w=~@.+\/-]{8,})|([\w=~@.+\/-]{8,}))|(?:(?:X-(?:[a-z]+-)?)?(?:Api-?)?(?:Key|Token)):[ \t]{0,5}([\w=~@.+\/-]{8,}))"|'(?:Authorization:[ \t]{0,5}(?:Basic[ \t]([a-z0-9+\/]{8,}={0,3})|(?:Bearer|(?:Api-)?Token)[ \t]([\w=~@.+\/-]{8,})|([\w=~@.+\/-]{8,}))|(?:(?:X-(?:[a-z]+-)?)?(?:Api-?)?(?:Key|Token)):[ \t]{0,5}([\w=~@.+\/-]{8,}))')(?:\B|\s|$)/dgi,
  ],
  // curl-auth-user
  [
    ['curl'],
    /\bcurl\b[\s\S]{0,2048}?[ \t\n\r](?:-u|--user)(?:=|[ \t]{0,5})("(:[^"]{3,}|[^:"]{3,}:|[^:"]{3,}:[^"]{3,})"|'([^:']{3,}:[^']{3,})'|((?:"[^"]{3,}"|'[^']{3,}'|[\w$@.-]+):(?:"[^"]{3,}"|'[^']{3,}'|[\w${}@.-]+)))(?:\s|$)/dg,
  ],
  // databricks-api-token
  [['dapi'], /\b(dapi[a-f0-9]{32}(?:-\d)?)(?=[^\w-]|$)/dg],
  // datadog-access-token
  [
    ['datadog'],
    /(?:datadog)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{40})(?=[^\w-]|$)/dgi,
  ],
  // defined-networking-api-token
  [
    ['dnkey'],
    /(?:dnkey)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(dnkey-[a-z0-9=_\-]{26}-[a-z0-9=_\-]{52})(?=[^\w-]|$)/dgi,
  ],
  // digitalocean-access-token
  [['doo_v1_'], /\b(doo_v1_[a-f0-9]{64})(?=[^\w-]|$)/dg],
  // digitalocean-pat
  [['dop_v1_'], /\b(dop_v1_[a-f0-9]{64})(?=[^\w-]|$)/dg],
  // digitalocean-refresh-token
  [['dor_v1_'], /\b(dor_v1_[a-f0-9]{64})(?=[^\w-]|$)/dgi],
  // discord-api-token
  [
    ['discord'],
    /(?:discord)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{64})(?=[^\w-]|$)/dgi,
  ],
  // discord-client-id
  [
    ['discord'],
    /(?:discord)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9]{18})(?=[^\w-]|$)/dgi,
  ],
  // discord-client-secret
  [
    ['discord'],
    /(?:discord)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9=_\-]{32})(?=[^\w-]|$)/dgi,
  ],
  // doppler-api-token
  [['dp.pt.'], /dp\.pt\.[a-z0-9]{43}/dgi],
  // droneci-access-token
  [
    ['droneci'],
    /(?:droneci)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // dropbox-api-token
  [
    ['dropbox'],
    /(?:dropbox)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{15})(?=[^\w-]|$)/dgi,
  ],
  // dropbox-long-lived-api-token
  [
    ['dropbox'],
    /(?:dropbox)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{11}(AAAAAAAAAA)[a-z0-9\-_=]{43})(?=[^\w-]|$)/dgi,
  ],
  // dropbox-short-lived-api-token
  [
    ['dropbox'],
    /(?:dropbox)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(sl\.[a-z0-9\-=_]{135})(?=[^\w-]|$)/dgi,
  ],
  // duffel-api-token
  [['duffel_'], /duffel_(?:test|live)_[a-z0-9_\-=]{43}/dgi],
  // dynatrace-api-token
  [['dt0c01.'], /dt0c01\.[a-z0-9]{24}\.[a-z0-9]{64}/dgi],
  // easypost-api-token
  [['ezak'], /\bEZAK[a-z0-9]{54}\b/dgi],
  // easypost-test-api-token
  [['eztk'], /\bEZTK[a-z0-9]{54}\b/dgi],
  // etsy-access-token
  [
    ['etsy'],
    /(?:(?:ETSY|[Ee]tsy))(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{24})(?=[^\w-]|$)/dgi,
  ],
  // facebook-access-token
  [['facebook'], /\b(\d{15,16}(\||%)[0-9a-z\-_]{27,40})(?=[^\w-]|$)/dgi],
  // facebook-page-access-token
  [['eaam', 'eaac'], /\b(EAA[MC][a-z0-9]{100,})(?=[^\w-]|$)/dgi],
  // facebook-secret
  [
    ['facebook'],
    /(?:facebook)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // fastly-api-token
  [
    ['fastly'],
    /(?:fastly)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9=_\-]{32})(?=[^\w-]|$)/dgi,
  ],
  // finicity-api-token
  [
    ['finicity'],
    /(?:finicity)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // finicity-client-secret
  [
    ['finicity'],
    /(?:finicity)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{20})(?=[^\w-]|$)/dgi,
  ],
  // finnhub-access-token
  [
    ['finnhub'],
    /(?:finnhub)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{20})(?=[^\w-]|$)/dgi,
  ],
  // flickr-access-token
  [
    ['flickr'],
    /(?:flickr)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // flutterwave-encryption-key
  [['flwseck_test'], /FLWSECK_TEST-[a-h0-9]{12}/dgi],
  // flutterwave-public-key
  [['flwpubk_test'], /FLWPUBK_TEST-[a-h0-9]{32}-X/dgi],
  // flutterwave-secret-key
  [['flwseck_test'], /FLWSECK_TEST-[a-h0-9]{32}-X/dgi],
  // flyio-access-token
  [
    ['fo1_', 'fm1', 'fm2_'],
    /\b((?:fo1_[\w-]{43}|fm1[ar]_[a-zA-Z0-9+\/]{100,}={0,3}|fm2_[a-zA-Z0-9+\/]{100,}={0,3}))(?=[^\w-]|$)/dg,
  ],
  // frameio-api-token
  [['fio-u-'], /fio-u-[a-z0-9\-_=]{64}/dgi],
  // freemius-secret-key
  [['secret_key'], /["']secret_key["']\s*=>\s*["'](sk_[\S]{29})["']/dgi],
  // freshbooks-access-token
  [
    ['freshbooks'],
    /(?:freshbooks)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{64})(?=[^\w-]|$)/dgi,
  ],
  // gcp-api-key
  [['aiza'], /\b(AIza[\w-]{35})(?=[^\w-]|$)/dg],
  // github-app-token
  [['ghu_', 'ghs_'], /(?:ghu|ghs)_[0-9a-zA-Z]{36}/dg],
  // github-fine-grained-pat
  [['github_pat_'], /github_pat_\w{82}/dg],
  // github-oauth
  [['gho_'], /gho_[0-9a-zA-Z]{36}/dg],
  // github-pat
  [['ghp_'], /ghp_[0-9a-zA-Z]{36}/dg],
  // github-refresh-token
  [['ghr_'], /ghr_[0-9a-zA-Z]{36}/dg],
  // gitlab-cicd-job-token
  [['glcbt-'], /glcbt-[0-9a-zA-Z]{1,5}_[0-9a-zA-Z_-]{20}/dg],
  // gitlab-deploy-token
  [['gldt-'], /gldt-[0-9a-zA-Z_\-]{20}/dg],
  // gitlab-feature-flag-client-token
  [['glffct-'], /glffct-[0-9a-zA-Z_\-]{20}/dg],
  // gitlab-feed-token
  [['glft-'], /glft-[0-9a-zA-Z_\-]{20}/dg],
  // gitlab-incoming-mail-token
  [['glimt-'], /glimt-[0-9a-zA-Z_\-]{25}/dg],
  // gitlab-kubernetes-agent-token
  [['glagent-'], /glagent-[0-9a-zA-Z_\-]{50}/dg],
  // gitlab-oauth-app-secret
  [['gloas-'], /gloas-[0-9a-zA-Z_\-]{64}/dg],
  // gitlab-pat
  [['glpat-'], /glpat-[\w-]{20}/dg],
  // gitlab-pat-routable
  [['glpat-'], /\bglpat-[0-9a-zA-Z_-]{27,300}\.[0-9a-z]{2}[0-9a-z]{7}\b/dg],
  // gitlab-ptt
  [['glptt-'], /glptt-[0-9a-f]{40}/dg],
  // gitlab-rrt
  [['gr1348941'], /GR1348941[\w-]{20}/dg],
  // gitlab-runner-authentication-token
  [['glrt-'], /glrt-[0-9a-zA-Z_\-]{20}/dg],
  // gitlab-runner-authentication-token-routable
  [['glrt-'], /\bglrt-t\d_[0-9a-zA-Z_\-]{27,300}\.[0-9a-z]{2}[0-9a-z]{7}\b/dg],
  // gitlab-scim-token
  [['glsoat-'], /glsoat-[0-9a-zA-Z_\-]{20}/dg],
  // gitlab-session-cookie
  [['_gitlab_session='], /_gitlab_session=[0-9a-z]{32}/dg],
  // gitter-access-token
  [
    ['gitter'],
    /(?:gitter)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9_-]{40})(?=[^\w-]|$)/dgi,
  ],
  // gocardless-api-token
  [
    ['live_', 'gocardless'],
    /(?:gocardless)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(live_[a-z0-9\-_=]{40})(?=[^\w-]|$)/dgi,
  ],
  // grafana-api-key
  [['eyjrijoi'], /\b(eyJrIjoi[A-Za-z0-9]{70,400}={0,3})(?=[^\w-]|$)/dgi],
  // grafana-cloud-api-token
  [['glc_'], /\b(glc_[A-Za-z0-9+\/]{32,400}={0,3})(?=[^\w-]|$)/dgi],
  // grafana-service-account-token
  [['glsa_'], /\b(glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8})(?=[^\w-]|$)/dgi],
  // harness-api-key
  [['pat.', 'sat.'], /(?:pat|sat)\.[a-zA-Z0-9_-]{22}\.[a-zA-Z0-9]{24}\.[a-zA-Z0-9]{20}/dg],
  // hashicorp-tf-api-token
  [['atlasv1'], /[a-z0-9]{14}\.(?:atlasv1)\.[a-z0-9\-_=]{60,70}/dgi],
  // hashicorp-tf-password
  [
    ['administrator_login_password', 'password'],
    /(?:administrator_login_password|password)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}("[a-z0-9=_\-]{8,20}")(?=[^\w-]|$)/dgi,
  ],
  // heroku-api-key
  [
    ['heroku'],
    /(?:heroku)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[^\w-]|$)/dgi,
  ],
  // heroku-api-key-v2
  [['hrku-aa'], /\b((HRKU-AA[0-9a-zA-Z_-]{58}))(?=[^\w-]|$)/dg],
  // hubspot-api-key
  [
    ['hubspot'],
    /(?:hubspot)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})(?=[^\w-]|$)/dgi,
  ],
  // huggingface-access-token
  [['hf_'], /\b(hf_(?:[a-z]{34}))(?=[^\w-]|$)/dgi],
  // huggingface-organization-api-token
  [['api_org_'], /\b(api_org_(?:[a-z]{34}))(?=[^\w-]|$)/dgi],
  // infracost-api-token
  [['ico-'], /\b(ico-[a-zA-Z0-9]{32})(?=[^\w-]|$)/dg],
  // intercom-api-key
  [
    ['intercom'],
    /(?:intercom)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9=_\-]{60})(?=[^\w-]|$)/dgi,
  ],
  // intra42-client-secret
  [
    ['intra', 's-s4t2ud-', 's-s4t2af-'],
    /\b(s-s4t2(?:ud|af)-[abcdef0123456789]{64})(?=[^\w-]|$)/dgi,
  ],
  // jfrog-api-key
  [
    ['jfrog', 'artifactory', 'bintray', 'xray'],
    /(?:jfrog|artifactory|bintray|xray)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{73})(?=[^\w-]|$)/dgi,
  ],
  // jfrog-identity-token
  [
    ['jfrog', 'artifactory', 'bintray', 'xray'],
    /(?:jfrog|artifactory|bintray|xray)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{64})(?=[^\w-]|$)/dgi,
  ],
  // jwt
  [
    ['ey'],
    /\b(ey[a-zA-Z0-9]{17,}\.ey[a-zA-Z0-9\/\\_-]{17,}\.(?:[a-zA-Z0-9\/\\_-]{10,}={0,2})?)(?=[^\w-]|$)/dg,
  ],
  // jwt-base64
  [
    ['zxlk'],
    /\bZXlK(?:(?:aGJHY2lPaU)|(?:aGNIVWlPaU)|(?:aGNIWWlPaU)|(?:aGRXUWlPaU)|(?:aU5qUWlP)|(?:amNtbDBJanBi)|(?:amRIa2lPaU)|(?:bGNHc2lPbn)|(?:bGJtTWlPaU)|(?:cWEzVWlPaU)|(?:cWQyc2lPb)|(?:cGMzTWlPaU)|(?:cGRpSTZJ)|(?:cmFXUWlP)|(?:clpYbGZiM0J6SWpwY)|(?:cmRIa2lPaUp)|(?:dWIyNWpaU0k2)|(?:d01tTWlP)|(?:d01uTWlPaU)|(?:d2NIUWlPaU)|(?:emRXSWlPaU)|(?:emRuUWlP)|(?:MFlXY2lPaU)|(?:MGVYQWlPaUp)|(?:MWNtd2l)|(?:MWMyVWlPaUp)|(?:MlpYSWlPaU)|(?:MlpYSnphVzl1SWpv)|(?:NElqb2)|(?:NE5XTWlP)|(?:NE5YUWlPaU)|(?:NE5YUWpVekkxTmlJNkl)|(?:NE5YVWlPaU)|(?:NmFYQWlPaU))[a-zA-Z0-9\/\\_+\-\r\n]{40,}={0,2}/dg,
  ],
  // kraken-access-token
  [
    ['kraken'],
    /(?:kraken)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9\/=_\+\-]{80,90})(?=[^\w-]|$)/dgi,
  ],
  // kubernetes-secret-yaml
  [
    ['secret'],
    /(?:\bkind:[ \t]*["']?\bsecret\b["']?[\s\S]{0,200}?\bdata:[\s\S]{0,100}?\s+([\w.-]+:(?:[ \t]*(?:\||>[-+]?)\s+)?[ \t]*(?:["']?[a-z0-9+\/]{10,}={0,3}["']?|\{\{[ \t\w"|$:=,.-]+}}|""|''))|\bdata:[\s\S]{0,100}?\s+([\w.-]+:(?:[ \t]*(?:\||>[-+]?)\s+)?[ \t]*(?:["']?[a-z0-9+\/]{10,}={0,3}["']?|\{\{[ \t\w"|$:=,.-]+}}|""|''))[\s\S]{0,200}?\bkind:[ \t]*["']?\bsecret\b["']?)/dgi,
  ],
  // kucoin-access-token
  [
    ['kucoin'],
    /(?:kucoin)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{24})(?=[^\w-]|$)/dgi,
  ],
  // kucoin-secret-key
  [
    ['kucoin'],
    /(?:kucoin)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[^\w-]|$)/dgi,
  ],
  // launchdarkly-access-token
  [
    ['launchdarkly'],
    /(?:launchdarkly)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9=_\-]{40})(?=[^\w-]|$)/dgi,
  ],
  // linear-api-key
  [['lin_api_'], /lin_api_[a-z0-9]{40}/dgi],
  // linear-client-secret
  [
    ['linear'],
    /(?:linear)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // linkedin-client-id
  [
    ['linkedin', 'linked_in', 'linked-in'],
    /(?:linked[_-]?in)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{14})(?=[^\w-]|$)/dgi,
  ],
  // linkedin-client-secret
  [
    ['linkedin', 'linked_in', 'linked-in'],
    /(?:linked[_-]?in)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{16})(?=[^\w-]|$)/dgi,
  ],
  // lob-api-key
  [
    ['test_', 'live_'],
    /(?:lob)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}((live|test)_[a-f0-9]{35})(?=[^\w-]|$)/dgi,
  ],
  // lob-pub-api-key
  [
    ['test_pub', 'live_pub', '_pub'],
    /(?:lob)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}((test|live)_pub_[a-f0-9]{31})(?=[^\w-]|$)/dgi,
  ],
  // mailchimp-api-key
  [
    ['mailchimp'],
    /(?:MailchimpSDK.initialize|mailchimp)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{32}-us\d\d)(?=[^\w-]|$)/dgi,
  ],
  // mailgun-private-api-token
  [
    ['mailgun'],
    /(?:mailgun)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(key-[a-f0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // mailgun-pub-key
  [
    ['mailgun'],
    /(?:mailgun)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(pubkey-[a-f0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // mailgun-signing-key
  [
    ['mailgun'],
    /(?:mailgun)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-h0-9]{32}-[a-h0-9]{8}-[a-h0-9]{8})(?=[^\w-]|$)/dgi,
  ],
  // mapbox-api-token
  [
    ['mapbox'],
    /(?:mapbox)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(pk\.[a-z0-9]{60}\.[a-z0-9]{22})(?=[^\w-]|$)/dgi,
  ],
  // mattermost-access-token
  [
    ['mattermost'],
    /(?:mattermost)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{26})(?=[^\w-]|$)/dgi,
  ],
  // maxmind-license-key
  [['_mmk'], /\b([A-Za-z0-9]{6}_[A-Za-z0-9]{29}_mmk)(?=[^\w-]|$)/dg],
  // messagebird-api-token
  [
    ['messagebird', 'message-bird', 'message_bird'],
    /(?:message[_-]?bird)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{25})(?=[^\w-]|$)/dgi,
  ],
  // messagebird-client-id
  [
    ['messagebird', 'message-bird', 'message_bird'],
    /(?:message[_-]?bird)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[^\w-]|$)/dgi,
  ],
  // microsoft-teams-webhook
  [
    ['webhook.office.com', 'webhookb2', 'incomingwebhook'],
    /https:\/\/[a-z0-9]+\.webhook\.office\.com\/webhookb2\/[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}@[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}\/IncomingWebhook\/[a-z0-9]{32}\/[a-z0-9]{8}-(?:[a-z0-9]{4}-){3}[a-z0-9]{12}/dg,
  ],
  // netlify-access-token
  [
    ['netlify'],
    /(?:netlify)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9=_\-]{40,46})(?=[^\w-]|$)/dgi,
  ],
  // new-relic-browser-api-token
  [
    ['nrjs-'],
    /(?:new-relic|newrelic|new_relic)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(NRJS-[a-f0-9]{19})(?=[^\w-]|$)/dgi,
  ],
  // new-relic-insert-key
  [
    ['nrii-'],
    /(?:new-relic|newrelic|new_relic)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(NRII-[a-z0-9-]{32})(?=[^\w-]|$)/dgi,
  ],
  // new-relic-user-api-id
  [
    ['new-relic', 'newrelic', 'new_relic'],
    /(?:new-relic|newrelic|new_relic)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{64})(?=[^\w-]|$)/dgi,
  ],
  // new-relic-user-api-key
  [
    ['nrak'],
    /(?:new-relic|newrelic|new_relic)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(NRAK-[a-z0-9]{27})(?=[^\w-]|$)/dgi,
  ],
  // notion-api-token
  [['ntn_'], /\b(ntn_[0-9]{11}[A-Za-z0-9]{32}[A-Za-z0-9]{3})(?=[^\w-]|$)/dg],
  // npm-access-token
  [['npm_'], /\b(npm_[a-z0-9]{36})(?=[^\w-]|$)/dgi],
  // nuget-config-password
  [['<add key='], /<add key=\"(?:(?:ClearText)?Password)\"\s*value=\"(.{8,})\"\s*\/>/dgi],
  // nytimes-access-token
  [
    ['nytimes', 'new-york-times', 'newyorktimes'],
    /(?:nytimes|new-york-times,|newyorktimes)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9=_\-]{32})(?=[^\w-]|$)/dgi,
  ],
  // octopus-deploy-api-key
  [['api-'], /\b(API-[A-Z0-9]{26})(?=[^\w-]|$)/dg],
  // okta-access-token
  [
    ['okta'],
    /(?:(?:(?:[Oo]kta|OKTA))(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(00[\w=\-]{40})(?=[^\w-]|$)/dgi,
  ],
  // openai-api-key
  [
    ['t3blbkfj'],
    /\b(sk-(?:proj|svcacct|admin)-(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})\b|sk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20})(?=[^\w-]|$)/dg,
  ],
  // openshift-user-token
  [['sha256~'], /\b(sha256~[\w-]{43})(?:[^\w-]|$)/dg],
  // perplexity-api-key
  [['pplx-'], /\b(pplx-[a-zA-Z0-9]{48})(?:[\x60'"\s;]|\\[nr]|$|\b)/dg],
  // plaid-api-token
  [
    ['plaid'],
    /(?:plaid)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(access-(?:sandbox|development|production)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[^\w-]|$)/dgi,
  ],
  // plaid-client-id
  [
    ['plaid'],
    /(?:plaid)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{24})(?=[^\w-]|$)/dgi,
  ],
  // plaid-secret-key
  [
    ['plaid'],
    /(?:plaid)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{30})(?=[^\w-]|$)/dgi,
  ],
  // planetscale-api-token
  [['pscale_tkn_'], /\b(pscale_tkn_[\w=\.-]{32,64})(?=[^\w-]|$)/dgi],
  // planetscale-oauth-token
  [['pscale_oauth_'], /\b(pscale_oauth_[\w=\.-]{32,64})(?=[^\w-]|$)/dg],
  // planetscale-password
  [['pscale_pw_'], /\b(pscale_pw_[\w=\.-]{32,64})(?=[^\w-]|$)/dgi],
  // postman-api-token
  [['pmak-'], /\b(PMAK-[a-f0-9]{24}\-[a-f0-9]{34})(?=[^\w-]|$)/dgi],
  // prefect-api-token
  [['pnu_'], /\b(pnu_[a-zA-Z0-9]{36})(?=[^\w-]|$)/dg],
  // privateai-api-token
  [
    ['privateai', 'private_ai', 'private-ai'],
    /(?:(?:private[_-]?ai)(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{32})(?=[^\w-]|$)/dgi,
  ],
  // pulumi-api-token
  [['pul-'], /\b(pul-[a-f0-9]{40})(?=[^\w-]|$)/dg],
  // pypi-upload-token
  [['pypi-ageichlwas5vcmc'], /pypi-AgEIcHlwaS5vcmc[\w-]{50,1000}/dg],
  // rapidapi-access-token
  [
    ['rapidapi'],
    /(?:rapidapi)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9_-]{50})(?=[^\w-]|$)/dgi,
  ],
  // readme-api-token
  [['rdme_'], /\b(rdme_[a-z0-9]{70})(?=[^\w-]|$)/dg],
  // rubygems-api-token
  [['rubygems_'], /\b(rubygems_[a-f0-9]{48})(?=[^\w-]|$)/dg],
  // scalingo-api-token
  [['tk-us-'], /\b(tk-us-[\w-]{48})(?=[^\w-]|$)/dg],
  // sendbird-access-id
  [
    ['sendbird'],
    /(?:sendbird)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[^\w-]|$)/dgi,
  ],
  // sendbird-access-token
  [
    ['sendbird'],
    /(?:sendbird)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{40})(?=[^\w-]|$)/dgi,
  ],
  // sendgrid-api-token
  [['sg.'], /\b(SG\.[a-z0-9=_\-\.]{66})(?=[^\w-]|$)/dgi],
  // sendinblue-api-token
  [['xkeysib-'], /\b(xkeysib-[a-f0-9]{64}\-[a-z0-9]{16})(?=[^\w-]|$)/dgi],
  // sentry-access-token
  [
    ['sentry'],
    /(?:sentry)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{64})(?=[^\w-]|$)/dgi,
  ],
  // sentry-org-token
  [
    ['sntrys_eyjpyxqio'],
    /\bsntrys_eyJpYXQiO[a-zA-Z0-9+\/]{10,200}(?:LCJyZWdpb25fdXJs|InJlZ2lvbl91cmwi|cmVnaW9uX3VybCI6)[a-zA-Z0-9+\/]{10,200}={0,2}_[a-zA-Z0-9+\/]{43}(?:[^a-zA-Z0-9+\/]|$)/dg,
  ],
  // sentry-user-token
  [['sntryu_'], /\b(sntryu_[a-f0-9]{64})(?=[^\w-]|$)/dg],
  // settlemint-application-access-token
  [['sm_aat'], /\b(sm_aat_[a-zA-Z0-9]{16})(?=[^\w-]|$)/dg],
  // settlemint-personal-access-token
  [['sm_pat'], /\b(sm_pat_[a-zA-Z0-9]{16})(?=[^\w-]|$)/dg],
  // settlemint-service-access-token
  [['sm_sat'], /\b(sm_sat_[a-zA-Z0-9]{16})(?=[^\w-]|$)/dg],
  // shippo-api-token
  [['shippo_'], /\b(shippo_(?:live|test)_[a-fA-F0-9]{40})(?=[^\w-]|$)/dg],
  // shopify-access-token
  [['shpat_'], /shpat_[a-fA-F0-9]{32}/dg],
  // shopify-custom-access-token
  [['shpca_'], /shpca_[a-fA-F0-9]{32}/dg],
  // shopify-private-app-access-token
  [['shppa_'], /shppa_[a-fA-F0-9]{32}/dg],
  // shopify-shared-secret
  [['shpss_'], /shpss_[a-fA-F0-9]{32}/dg],
  // sidekiq-secret
  [
    ['bundle_enterprise__contribsys__com', 'bundle_gems__contribsys__com'],
    /(?:BUNDLE_ENTERPRISE__CONTRIBSYS__COM|BUNDLE_GEMS__CONTRIBSYS__COM)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-f0-9]{8}:[a-f0-9]{8})(?=[^\w-]|$)/dgi,
  ],
  // sidekiq-sensitive-url
  [
    ['gems.contribsys.com', 'enterprise.contribsys.com'],
    /\bhttps?:\/\/([a-f0-9]{8}:[a-f0-9]{8})@(?:gems.contribsys.com|enterprise.contribsys.com)(?:[\/|\#|\?|:]|$)/dgi,
  ],
  // slack-app-token
  [['xapp'], /xapp-\d-[A-Z0-9]+-\d+-[a-z0-9]+/dgi],
  // slack-bot-token
  [['xoxb'], /xoxb-[0-9]{10,13}-[0-9]{10,13}[a-zA-Z0-9-]*/dg],
  // slack-config-access-token
  [['xoxe.xoxb-', 'xoxe.xoxp-'], /xoxe.xox[bp]-\d-[A-Z0-9]{163,166}/dgi],
  // slack-config-refresh-token
  [['xoxe-'], /xoxe-\d-[A-Z0-9]{146}/dgi],
  // slack-legacy-bot-token
  [['xoxb'], /xoxb-[0-9]{8,14}-[a-zA-Z0-9]{18,26}/dg],
  // slack-legacy-token
  [['xoxo', 'xoxs'], /xox[os]-\d+-\d+-\d+-[a-fA-F\d]+/dg],
  // slack-legacy-workspace-token
  [['xoxa', 'xoxr'], /xox[ar]-(?:\d-)?[0-9a-zA-Z]{8,48}/dg],
  // slack-user-token
  [['xoxp-', 'xoxe-'], /xox[pe](?:-[0-9]{10,13}){3}-[a-zA-Z0-9-]{28,34}/dg],
  // slack-webhook-url
  [
    ['hooks.slack.com'],
    /(?:https?:\/\/)?hooks.slack.com\/(?:services|workflows|triggers)\/[A-Za-z0-9+\/]{43,56}/dg,
  ],
  // snyk-api-token
  [
    ['snyk'],
    /(?:snyk[_.-]?(?:(?:api|oauth)[_.-]?)?(?:key|token))(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[^\w-]|$)/dgi,
  ],
  // sonar-api-token
  [
    ['sonar'],
    /(?:sonar[_.-]?(?:login|token))(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9=_\-]{40})(?=[^\w-]|$)/dgi,
  ],
  // sourcegraph-access-token
  [
    ['sgp_', 'sourcegraph'],
    /\b(\b(sgp_(?:[a-fA-F0-9]{16}|local)_[a-fA-F0-9]{40}|sgp_[a-fA-F0-9]{40})\b)(?=[^\w-]|$)/dgi,
  ],
  // square-access-token
  [['sq0atp-', 'eaaa'], /\b((?:EAAA|sq0atp-)[\w-]{22,60})(?=[^\w-]|$)/dg],
  // squarespace-access-token
  [
    ['squarespace'],
    /(?:squarespace)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[^\w-]|$)/dgi,
  ],
  // stripe-access-token
  [
    ['sk_test', 'sk_live', 'sk_prod', 'rk_test', 'rk_live', 'rk_prod'],
    /\b((?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99})(?=[^\w-]|$)/dg,
  ],
  // sumologic-access-id
  [
    ['sumo'],
    /(?:(?:(?:[Ss]umo|SUMO))(?:[ \t\w.-]{0,20})[\s'"]{0,3})(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(su[a-zA-Z0-9]{12})(?=[^\w-]|$)/dgi,
  ],
  // sumologic-access-token
  [
    ['sumo'],
    /(?:(?:[Ss]umo|SUMO))(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{64})(?=[^\w-]|$)/dgi,
  ],
  // telegram-bot-api-token
  [
    ['telegr'],
    /(?:telegr)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9]{5,16}:(?:A)[a-z0-9_\-]{34})(?=[^\w-]|$)/dgi,
  ],
  // travisci-access-token
  [
    ['travis'],
    /(?:travis)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{22})(?=[^\w-]|$)/dgi,
  ],
  // twilio-api-key
  [['sk'], /SK[0-9a-fA-F]{32}/dg],
  // twitch-api-token
  [
    ['twitch'],
    /(?:twitch)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{30})(?=[^\w-]|$)/dgi,
  ],
  // twitter-access-secret
  [
    ['twitter'],
    /(?:twitter)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{45})(?=[^\w-]|$)/dgi,
  ],
  // twitter-access-token
  [
    ['twitter'],
    /(?:twitter)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([0-9]{15,25}-[a-zA-Z0-9]{20,40})(?=[^\w-]|$)/dgi,
  ],
  // twitter-api-key
  [
    ['twitter'],
    /(?:twitter)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{25})(?=[^\w-]|$)/dgi,
  ],
  // twitter-api-secret
  [
    ['twitter'],
    /(?:twitter)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{50})(?=[^\w-]|$)/dgi,
  ],
  // twitter-bearer-token
  [
    ['twitter'],
    /(?:twitter)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(A{22}[a-zA-Z0-9%]{80,100})(?=[^\w-]|$)/dgi,
  ],
  // typeform-api-token
  [
    ['tfp_'],
    /(?:typeform)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(tfp_[a-z0-9\-_\.=]{59})(?=[^\w-]|$)/dgi,
  ],
  // vault-batch-token
  [['hvb.'], /\b(hvb\.[\w-]{138,300})(?=[^\w-]|$)/dg],
  // vault-service-token
  [['hvs.', 's.'], /\b((?:hvs\.[\w-]{90,120}|s\.(?:[a-z0-9]{24})))(?=[^\w-]|$)/dgi],
  // yandex-access-token
  [
    ['yandex'],
    /(?:yandex)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(t1\.[A-Z0-9a-z_-]+[=]{0,2}\.[A-Z0-9a-z_-]{86}[=]{0,2})(?=[^\w-]|$)/dgi,
  ],
  // yandex-api-key
  [
    ['yandex'],
    /(?:yandex)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(AQVN[A-Za-z0-9_\-]{35,38})(?=[^\w-]|$)/dgi,
  ],
  // yandex-aws-access-token
  [
    ['yandex'],
    /(?:yandex)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}(YC[a-zA-Z0-9_\-]{38})(?=[^\w-]|$)/dgi,
  ],
  // zendesk-secret-key
  [
    ['zendesk'],
    /(?:zendesk)(?:[ \t\w.-]{0,20})[\s'"]{0,3}(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)[\x60'"\s=]{0,5}([a-z0-9]{40})(?=[^\w-]|$)/dgi,
  ],
];
