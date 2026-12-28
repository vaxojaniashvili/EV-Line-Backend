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

| მისამართი                                                                         | რას აკეთებს                                                           |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `POST /auth/register`, `/auth/login`, `/auth/logout`                              | რეგისტრაცია, შესვლა, გასვლა                                           |
| `WS /live`                                                                        | რა შეიცვალა: აპი და ადმინის პანელი მაშინვე ახლდება                    |
| `POST /auth/register/code`                                                        | რეგისტრაციის კოდი SMS-ით (ახლა `123456`)                              |
| `POST /auth/password/code`, `/verify`, `/reset`                                   | პაროლის აღდგენა SMS კოდით                                             |
| `GET`, `PATCH /me`, `PUT /me/avatar`                                              | პროფილი და ფოტო                                                       |
| `POST /me/verification`                                                           | მართვის მოწმობა და პირადობა შესამოწმებლად                             |
| `GET /me/favorites`, `PUT`, `DELETE /me/favorites/:id`                            | რჩეულები                                                              |
| `GET /cars`, `/cars/:id`, `/chargers`                                             | მანქანები და დამტენები, სტუმრისთვისაც                                 |
| `GET`, `POST /rentals`                                                            | ჩემი ქირაობები, დაჯავშნა                                              |
| `POST /rentals/:id/cancel`, `/extend`, `PUT /rentals/:id/lock`                    | გაუქმება (დადასტურებამდე მაშინვე, მერე მოთხოვნით), გაგრძელება, საკეტი |
| `POST /rentals/:id/inspections/pickup`, `/return`                                 | 5 ფოტო აყვანისას და დაბრუნებისას                                      |
| `GET`, `POST /hosting/listings`, `PUT`, `PATCH`, `DELETE /hosting/listings/:id`   | ჩემი გასაქირავებელი მანქანები                                         |
| `GET /hosting/requests`, `POST /hosting/requests/:id/answer`                      | ჯავშნები ჩემს მანქანებზე                                              |
| `GET /hosting/balance`, `POST /hosting/withdrawals`                               | ბალანსი და გატანა                                                     |
| `POST /hosting/requests/:id/cancellation`, `POST /admin/rentals/:id/cancellation` | გაუქმებაზე პასუხი: მფლობელი ან ადმინი                                 |
| `GET /admin/stats`, `/admin/rentals`, `/admin/users`                              | ადმინის მიმოხილვა და სიები                                            |
| `GET /admin/verifications`, `/withdrawals`, `POST .../:id`, `/admin/listings/:id` | ადმინის გადაწყვეტილებები                                              |
| `GET`, `POST /admin/cars`, `GET`, `PUT`, `PATCH`, `DELETE /admin/cars/:id`        | ყველა მანქანის მართვა, კომპანიის მანქანის დამატება                    |
| `POST /admin/rentals/:id/cancel`, `/complete`                                     | ჯავშნის გაუქმება ან დასრულება ადმინის მიერ                            |
| `GET /admin/users/:id`, `POST /admin/users/:id/block`                             | მომხმარებლის გვერდი, დაბლოკვა                                         |
| `POST /admin/chargers`, `PUT`, `DELETE /admin/chargers/:id`                       | დამტენების მართვა                                                     |
| `GET /files/:id`                                                                  | ფოტო. საბუთებს მხოლოდ პატრონი და ადმინი ხსნის                         |

## პარამეტრები ადმინ პანელიდან

ფასები, ფასდაკლებები, საკომისიო, აყვანის ადგილები, დახმარების ნომერი, FAQ, წესები და სიები ინახება ცხრილში `settings`. აპი მათ `GET /v1/settings`-ით იღებს, ადმინი ცვლის `PUT /v1/admin/settings`-ით. სანამ ადმინი პირველად შეინახავს, მოქმედებს `src/modules/settings/defaults.ts`. `COMMISSION_PERCENT` მხოლოდ ეს საწყისი მნიშვნელობაა.

აპი დაჯავშნისას ეკრანზე ნაჩვენებ ჯამსაც აგზავნის. თუ პირობები ამასობაში შეიცვალა, პასუხია `settings-changed` და ჯავშანი არ იქმნება. ჯავშანი თავისი დღის ფასსა და საკომისიოს ინახავს.

## უსაფრთხოება

- **შესვლის ტოკენი:** ბაზაში მხოლოდ მისი ჰეშია. მომხმარებლის სესია 90 დღეში იწურება, ან 30 დღეში, თუ აპი არ გახსნა. ადმინისა 7 დღეში, ან 12 საათში უმოქმედობის შემდეგ.
- **SMS კოდი:** 6 ციფრი, 5 ცდა, დღეში 5 კოდი. ადმინის პაროლი SMS-ით არ იცვლება, მხოლოდ სერვერზე: `npm run seed`.
- **ადმინის ცვლილებები:** ყველა იწერება ცხრილში `admin_actions`: ვინ, რა და როდის.
- **ლიმიტები:** მოთხოვნები, არასწორი პაროლები, ფოტოების ატვირთვა და ღია კავშირები შეზღუდულია (`src/lib/limits.ts`, `src/lib/live.ts`). ითვლება ერთი სერვერის მეხსიერებაში.
- **სტუმარი** მანქანის ნომერსა და მისამართს ვერ ხედავს.

## ნამდვილ სერვერზე

`npm start` თვითონ რთავს `NODE_ENV=production`-ს და არ გაეშვება, თუ `OTP_FIXED_CODE` ან `SEED_DEMO` ჩართულია. საჭიროა `DATABASE_URL` (სხვა კომპიუტერზე `?sslmode=verify-full`-ით), HTTPS და პროქსის უკან `TRUST_PROXY=1`. პირველ ადმინს ქმნის `npm run seed` (`ADMIN_*` ცვლადებით), იგივე ბრძანება პაროლსაც ცვლის.

ჯერ დასაწერია: SMS კომპანია (`src/lib/sms.ts`), გადახდები, მანქანის საკეტთან და დამტენებთან კავშირი. სანამ გადახდები არ არის, ადმინი ჯავშანს ხელით ნიშნავს გადახდილად, და მფლობელი თანხას მხოლოდ ამის შემდეგ გაიტანს.
