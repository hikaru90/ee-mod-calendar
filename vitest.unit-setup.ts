import { bindTestReaderLocale } from 'eigen-sdk/official/test-kernel'

// Every unit spec reads English unless it binds another language (the core binds the real reader-locale host).
bindTestReaderLocale('en')
