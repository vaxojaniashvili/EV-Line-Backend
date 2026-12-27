# ev-line-backend

EV Line აპის სერვერი. Node 22, Express 5, TypeScript, PostgreSQL (Drizzle).

## გაშვება

```bash
npm install
cp .env.example .env
npm run dev
```

მისამართი: `http://localhost:4000/v1`. ბაზის დაყენება არ არის საჭირო: სანამ `DATABASE_URL` ცარიელია, PostgreSQL თვითონ სერვერშია ჩაშენებული და მონაცემები `.data/` საქაღალდეშია. პირველ გაშვებაზე სადემონსტრაციო მანქანები, დამტენები და ორი ანგარიში ემატება:

|              | ტელეფონი  | პაროლი   |
| ------------ | --------- | -------- |
| მომხმარებელი | 555123456 | 123456   |
| ადმინი       | 500000001 | admin123 |

ბაზის TablePlus-ში სანახავად ნამდვილი PostgreSQL-ია საჭირო: `.env`-ში ჩაწერე `DATABASE_URL=postgres://...` და `SEED_DEMO=true`.

`npm test` ტესტებს უშვებს, `npm run typecheck` ტიპებს ამოწმებს. `src/db/schema.ts`-ის შეცვლის შემდეგ: `npm run db:generate`. მიგრაციები გაშვებისას თვითონ სრულდება.

## API

ყველაფერი `/v1`-ის ქვეშაა. შესული მომხმარებელი აგზავნის `Authorization: Bearer <token>`. შეცდომა ყოველთვის ასეთია: `{ "error": { "code": "car-busy" } }`. დრო მილიწამებშია, თანხა მთელ ლარში. ფოტოები იგზავნება `multipart/form-data`-თი: თითო ფოტო თავის ველში, დანარჩენი მონაცემები JSON-ად ველში `data`.

| მისამართი                                                                       | რას აკეთებს                                   |
| ------------------------------------------------------------------------------- | --------------------------------------------- |
| `POST /auth/register`, `/auth/login`, `/auth/logout`                            | რეგისტრაცია, შესვლა, გასვლა                   |
| `POST /auth/password/code`, `/verify`, `/reset`                                 | პაროლის აღდგენა SMS კოდით                     |
| `GET`, `PATCH /me`, `PUT /me/avatar`                                            | პროფილი და ფოტო                               |
| `POST /me/verification`                                                         | მართვის მოწმობა და პირადობა შესამოწმებლად     |
| `GET /me/favorites`, `PUT`, `DELETE /me/favorites/:id`                          | რჩეულები                                      |
| `GET /cars`, `/cars/:id`, `/chargers`                                           | მანქანები და დამტენები, სტუმრისთვისაც         |
| `GET`, `POST /rentals`                                                          | ჩემი ქირაობები, დაჯავშნა                      |
| `POST /rentals/:id/cancel`, `/extend`, `PUT /rentals/:id/lock`                  | გაუქმება, გაგრძელება, საკეტი                  |
| `POST /rentals/:id/inspections/pickup`, `/return`                               | 5 ფოტო აყვანისას და დაბრუნებისას              |
| `GET`, `POST /hosting/listings`, `PUT`, `PATCH`, `DELETE /hosting/listings/:id` | ჩემი გასაქირავებელი მანქანები                 |
| `GET /hosting/requests`, `POST /hosting/requests/:id/answer`                    | ჯავშნები ჩემს მანქანებზე                      |
| `GET /hosting/balance`, `POST /hosting/withdrawals`                             | ბალანსი და გატანა                             |
| `GET /admin/stats`, `/admin/rentals`, `/admin/users`                            | ადმინის მიმოხილვა და სიები                    |
| `GET /admin/verifications`, `/listings`, `/withdrawals`, `POST .../:id`         | ადმინის გადაწყვეტილებები                      |
| `GET /files/:id`                                                                | ფოტო. საბუთებს მხოლოდ პატრონი და ადმინი ხსნის |

## ნამდვილ სერვერზე

`NODE_ENV=production`, `DATABASE_URL`, ცარიელი `OTP_FIXED_CODE`, პროქსის უკან `TRUST_PROXY=1`, და HTTPS. პირველ ადმინს ქმნის `npm run seed` (`ADMIN_*` ცვლადებით). ჯერ დასაწერია: SMS კომპანია (`src/lib/sms.ts`), გადახდები, მანქანის საკეტთან და დამტენებთან კავშირი.
