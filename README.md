# Digital Twin Backend

Quickstart to run the Express + Socket.IO backend locally.

## Environment
Create a `.env` file in the `Backend` folder with the following variables (replace placeholders):

MONGO_URI=mongodb+srv://<username>:<password>@<clustername>/digitaltwinDB?retryWrites=true&w=majority
PORT=4000
JWT_SECRET=YOUR_VERY_STRONG_AND_COMPLEX_SECRET_KEY_HERE_USE_A_RANDOM_STRING

Make sure to keep the `.env` file secret and do NOT commit it to source control.

## Install
Open PowerShell in the `Backend` folder and run:

```powershell
npm install
```

## Run
Start the server:

```powershell
npm run start
# or for development with nodemon (install nodemon globally or as dev dep):
npm run dev
```

The server listens on `http://localhost:4000` by default.

## User creation
Users are automatically created on first login. For example, if you log in with username `daksh`, a TwinState will be created for `daksh` and the server will begin generating simulated vitals for that user.
You can also use the `/api/auth/register` endpoint to create a user explicitly.

## Authentication (login / register)
Login (unprotected): POST `/api/auth/login`
Register (unprotected): POST `/api/auth/register`

Example PowerShell (login):

```powershell
$body = @{ username = 'patient_A' } | ConvertTo-Json
Invoke-RestMethod -Uri http://localhost:4000/api/auth/login -Method Post -Body $body -ContentType 'application/json'
```

The server responds with a JSON containing a `token` (JWT). Use that token to call protected endpoints.

## Protected endpoints
Include the Authorization header in this format:

Authorization: Bearer <token>

Example (get live twin data):

```powershell
$token = '<paste-token-here>'
Invoke-RestMethod -Uri http://localhost:4000/api/twin/live -Method Get -Headers @{ Authorization = "Bearer $token" }
```

## Real-time (Socket.IO)
After obtaining a token and the `userId` on login, connect the client to the Socket.IO server at `http://localhost:4000`.
After connecting emit `registerUser` with the `userId` to join the private room for realtime updates. Example if you logged in as `daksh` and received `userId` in the login response:

socket.emit('registerUser', '<your_userId_here>');

The server emits these events:
- `twinStateUpdate` (scoped to user room)
- `alertsUpdate` (global)

## Notes & next steps
- Replace the MONGO_URI and JWT_SECRET before running in production.
- Consider adding proper password handling and user model if you need real authentication.
