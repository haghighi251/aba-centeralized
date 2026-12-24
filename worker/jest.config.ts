/** @type {import('ts-jest').JestConfigWithTsJest} **/
module.exports = {
  testEnvironment: "node",
  // Compiled copies in dist/ would run every suite twice, against old code.
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
  transform: {
    "^.+.tsx?$": ["ts-jest",{}],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@application/(.*)$': '<rootDir>/src/application/$1',
    '^@infrastructure/(.*)$': '<rootDir>/src/infrastructure/$1',
    '^@domain/(.*)$': '<rootDir>/src/domain/$1',
    '^@__mock__/(.*)$': '<rootDir>/src/__mock__/$1',
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'json', 'node'],
};