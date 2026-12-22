# StoreTracker Pro

Stock management for a stores room: QR-coded bays, book in and out by 4-digit PIN, job number and PO number.

- `public/` is the website. It needs no build step.
- `supabase/schema.sql` creates the database and its access rules.

## One-off setup

1. **Database.** In Supabase, open SQL Editor, paste all of `supabase/schema.sql` and select Run. Do the same with `supabase/starter-data.sql` for example bays.
2. **Stop strangers signing up.** In Authentication settings, turn off new user sign-ups.
3. **Create sign-ins.** In Authentication > Users, add one user for yourself and one for the scanning device.
4. **Give them access.** In SQL Editor, run this with your own two email addresses:

       insert into public.members (user_id, role)
       select id, 'admin' from auth.users where email = 'you@example.com';
       insert into public.members (user_id, role)
       select id, 'device' from auth.users where email = 'stores@example.com';

5. **Connect the website.** Put the project URL and publishable key in `public/config.js`.
6. **Publish.** Host the `public` folder (for example on Cloudflare).
7. **In the app.** Sign in as admin, open Setup, and add your bays and people.

## Who can do what

| | Admin sign-in | Device sign-in |
|---|---|---|
| See map, search, book in and out (with a PIN) | Yes | Yes |
| Bays, people, PINs, logo, colours, labels | Yes | No |

Nothing is readable without signing in. PINs are stored scrambled (hashed), and five wrong PINs lock that sign-in for five minutes.

Never put the database password or the secret key in this repository.
