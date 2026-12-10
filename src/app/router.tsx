import { createBrowserRouter } from "react-router-dom";
import AdminLayout from "../layouts/AdminLayout";

import ClubApplyPage from "../pages/ClubApplyPage";
import ClubPage from "../pages/ClubPage";
import CompetitionsPage from "../pages/CompetitionsPage";
import CompetitionsPublicPage from "../pages/CompetitionsPublicPage";
import DashboardPage from "../pages/DashboardPage";
import HomePage from "../pages/HomePage";
import PlayersPage from "../pages/PlayersPage";
import RegistrationPage from "../pages/RegistrationPage";
import ResultsPage from "../pages/ResultsPage";
import ScoringPage from "../pages/ScoringPage";
import AdminUsersPage from "../pages/AdminUsersPage";
import PrivacyPage from "../pages/PrivacyPage";
import GrandPrixPage from "../pages/GrandPrixPage";
import GuestbookPage from "../pages/GuestbookPage";
import AdminGuestbookPage from "../pages/AdminGuestbookPage";
import AdminGrandPrixSyncPage from "../pages/AdminGrandPrixSyncPage";
import ReglerPage from "../pages/ReglerPage";
import BonusjaktenPage from "../pages/BonusjaktenPage";
import ResetAdminPasswordPage from "../pages/ResetAdminPasswordPage";

export const router = createBrowserRouter([
    {
        path: "/reset-admin-password",
        element: <ResetAdminPasswordPage />,
    },
    {
        path: "/",
        element: <HomePage />,
    },
    {
        path: "/grand-prix",
        element: <GrandPrixPage />,
    },
    {
        path: "/gastbok",
        element: <GuestbookPage />,
    },
    {
        path: "/regler",
        element: <ReglerPage />,
    },
    {
        path: "/bonusjakten",
        element: <BonusjaktenPage />,
    },
    {
        path: "/privacy",
        element: <PrivacyPage />,
    },
    {
        path: "/registration",
        element: <RegistrationPage />,
    },
    {
        path: "/club",
        element: <ClubPage />,
    },
    {
        path: "/club-apply",
        element: <ClubApplyPage />,
    },
    {
        path: "/results",
        element: <ResultsPage />,
    },
    {
        path: "/competitions",
        element: <CompetitionsPublicPage />,
    },
    {
        path: "/admin",
        element: <AdminLayout />,
        children: [
            {
                index: true,
                element: <DashboardPage />,
            },
            {
                path: "players",
                element: <PlayersPage />,
            },
            {
                path: "competitions",
                element: <CompetitionsPage />,
            },
            {
                path: "registration",
                element: <RegistrationPage />,
            },
            {
                path: "scoring",
                element: <ScoringPage />,
            },
            {
                path: "results",
                element: <ResultsPage isAdmin />,
            },
            {
                path: "users",
                element: <AdminUsersPage />,
            },
            {
                path: "guestbook",
                element: <AdminGuestbookPage />,
            },
            {
                path: "grand-prix",
                element: <AdminGrandPrixSyncPage />,
            },
        ],
    },
]);
