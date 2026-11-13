# Naguib Selim — Turn Dashboard

Private project workspace for the Naguib Selim fabric shop turn-management application.

## Planned deployment
- Cloudflare Workers for the API and static web application.
- Cloudflare D1 for persistent data.
- Live refresh only while the app is open; no background push notifications in the first release.

## Security rules
- Never commit passwords, API tokens, database credentials, or recovery secrets.
- Configure administrator credentials as Cloudflare Worker secrets.
- Use HTTPS and secure, HttpOnly session cookies.
- Do not use this application with real customer or employee data until authentication, authorization, data validation, and deployment checks are complete.

## Release status
Initial private repository created. Implementation and deployment are not yet complete.
