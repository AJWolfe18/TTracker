# Contributing to TrumpyTracker

Thank you for your interest in contributing to TrumpyTracker! This project aims to promote government transparency and accountability through open-source collaboration.

## Table of Contents
- [Code of Conduct](#code-of-conduct)
- [How to Contribute](#how-to-contribute)
- [Development Setup](#development-setup)
- [Making a Change](#making-a-change)
- [Reporting Issues](#reporting-issues)
- [License](#license)

## Code of Conduct

### Our Pledge

We are committed to providing a welcoming and harassment-free experience for everyone, regardless of:
- Political affiliation or beliefs
- Level of experience
- Gender identity and expression
- Sexual orientation
- Disability
- Personal appearance
- Body size
- Race, ethnicity, or religion
- Technology choices

### Expected Behavior

- Be respectful of differing viewpoints
- Accept constructive criticism gracefully
- Focus on what's best for the project
- Show empathy towards other contributors
- Maintain political neutrality in code and documentation
- Respect the project's accountability mission

### Unacceptable Behavior

- Harassment or discriminatory language
- Personal or political attacks
- Publishing others' private information
- Conduct inappropriate for a professional setting
- Attempting to bias the tracking system
- Removing or censoring legitimate accountability data

## How to Contribute

### Ways to Contribute

1. **Code Contributions**
   - Fix bugs
   - Add features
   - Improve performance
   - Enhance UI/UX

2. **Documentation**
   - Improve existing docs
   - Add examples
   - Translate documentation
   - Create tutorials

3. **Testing**
   - Report bugs
   - Test new features
   - Verify fixes
   - Performance testing

4. **Design**
   - UI improvements
   - Mobile responsiveness
   - Accessibility enhancements
   - Data visualizations

5. **Data Quality**
   - Report inaccurate entries
   - Suggest source improvements
   - Verify unverified entries
   - Identify duplicates

## Development Setup

You need Node.js 22 and Git.

```bash
git clone https://github.com/YOUR_USERNAME/TTracker.git
cd TTracker
npm ci
npm run dev        # the site, with hot reload
```

The site is React and TypeScript with plain CSS, built with Vite (`src/`). The data jobs are plain Node.js (`scripts/`) on
Supabase, started by GitHub Actions. The admin page is a second page in the same build (`admin.html`, `src/admin/`). The system map is in
[ARCHITECTURE.md](ARCHITECTURE.md).

The tests below need no keys. The data jobs do: ask in an issue before working on one.

## Making a Change

1. Branch from `test`, never from `main`. `main` is the live site.
2. Keep the change small and about one thing.
3. Run the checks. CI runs the same ones.

```bash
npm run lint       # ESLint and the type check
npm run test:ui    # site tests
npm run qa:smoke   # data job tests
```

4. Open a pull request against `test` that says what changed and why. Add a screenshot for anything visible, at phone
   width too.

### Code style

- Comments say why, not what. No commented-out code.
- Small files and functions. ESLint warns about long ones; its errors block.
- Read and follow the code around your change. The patterns in use are in [code-patterns.md](code-patterns.md).
- Database changes are numbered files in `migrations/` that can run twice without harm.

## Reporting Issues

### Bug Reports

Use this template:

```markdown
**Bug Description**
Clear description of the issue

**Steps to Reproduce**
1. Go to...
2. Click on...
3. See error

**Expected Behavior**
What should happen

**Actual Behavior**
What actually happens

**Screenshots**
If applicable

**Environment**
- Browser:
- Device:
- OS:

**Additional Context**
Any other information
```

### Feature Requests

Use this template:

```markdown
**Feature Description**
What you want to add

**Use Case**
Why this would be useful

**Proposed Solution**
How it might work

**Alternatives Considered**
Other options explored

**Additional Context**
Mockups, examples, etc.
```

### Security Issues

**DO NOT** create public issues for security vulnerabilities!

Instead:
1. Email contact.trumpytracker@gmail.com
2. Include detailed description
3. Steps to reproduce
4. Potential impact
5. Suggested fix (if any)

## License

By contributing, you agree that your contributions will be licensed under the same public domain license as the project.

## Questions?

If you have questions about contributing:

1. Check existing documentation
2. Search closed issues
3. Ask in GitHub Discussions
4. Email contact.trumpytracker@gmail.com

Thank you for helping make government more transparent and accountable!

---

*Last Updated: December 21, 2026*
*Contributing Guide Version: 1.0*
